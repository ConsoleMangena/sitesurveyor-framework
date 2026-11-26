import { useCallback, useMemo, useState } from "react";
import { Eye, EyeOff, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import ErrorNotice from "@/components/errors/ErrorNotice.tsx";
import { DashboardHeader } from "@/components/dashboard/DashboardShell.tsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.tsx";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAsyncAction } from "../../hooks/useAsyncAction.ts";
import { cn } from "../../lib/utils.ts";
import {
  adminSetInquiryStatus,
  adminSetOrderStatus,
  adminSetReviewHidden,
  listInquiriesAdmin,
  listListingReviewsAdmin,
  listMarketReviewsAdmin,
  listOrdersAdmin,
  type InquiryAdminRow,
  type ListingReviewAdminRow,
  type MarketReviewAdminRow,
  type OrderAdminRow,
} from "../../lib/repositories/adminControls.ts";

interface AdminMarketplacePageProps {
  isPlatformAdmin: boolean;
}

type Tab = "reviews" | "listingReviews" | "orders" | "inquiries";

const TABS: { id: Tab; label: string }[] = [
  { id: "reviews", label: "Professional/firm reviews" },
  { id: "listingReviews", label: "Listing reviews" },
  { id: "orders", label: "Orders" },
  { id: "inquiries", label: "Inquiries" },
];

const ORDER_STATUSES = ["pending", "paid", "failed", "refunded", "cancelled", "disputed"];
const INQUIRY_STATUSES = ["pending", "accepted", "declined", "cancelled"];

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  } catch {
    return iso;
  }
}

export default function AdminMarketplacePage({ isPlatformAdmin }: AdminMarketplacePageProps) {
  const [tab, setTab] = useState<Tab>("reviews");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [reviews, setReviews] = useState<MarketReviewAdminRow[]>([]);
  const [listingReviews, setListingReviews] = useState<ListingReviewAdminRow[]>([]);
  const [orders, setOrders] = useState<OrderAdminRow[]>([]);
  const [inquiries, setInquiries] = useState<InquiryAdminRow[]>([]);

  const load = useCallback(async () => {
    if (!isPlatformAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const [r, lr, o, i] = await Promise.all([
        listMarketReviewsAdmin(),
        listListingReviewsAdmin(),
        listOrdersAdmin(),
        listInquiriesAdmin(),
      ]);
      setReviews(r);
      setListingReviews(lr);
      setOrders(o);
      setInquiries(i);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load marketplace data.");
    } finally {
      setLoading(false);
    }
  }, [isPlatformAdmin]);

  useAsyncAction(load, [load]);

  const toggleReviewHidden = async (
    table: "market_reviews" | "marketplace_listing_reviews",
    id: string,
    hidden: boolean,
  ) => {
    setBusy(true);
    try {
      await adminSetReviewHidden(table, id, hidden);
      if (table === "market_reviews") {
        setReviews((cur) => cur.map((r) => (r.id === id ? { ...r, is_hidden: hidden } : r)));
      } else {
        setListingReviews((cur) => cur.map((r) => (r.id === id ? { ...r, is_hidden: hidden } : r)));
      }
      toast.success(hidden ? "Review hidden." : "Review restored.");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to update review.");
    } finally {
      setBusy(false);
    }
  };

  const changeOrderStatus = async (order: OrderAdminRow, status: string) => {
    setBusy(true);
    try {
      await adminSetOrderStatus(order.id, status);
      setOrders((cur) => cur.map((o) => (o.id === order.id ? { ...o, payment_status: status } : o)));
      toast.success(`Order ${order.id.slice(0, 8)} marked ${status}.`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to update order.");
    } finally {
      setBusy(false);
    }
  };

  const changeInquiryStatus = async (inquiry: InquiryAdminRow, status: string) => {
    setBusy(true);
    try {
      await adminSetInquiryStatus(inquiry.id, status);
      setInquiries((cur) => cur.map((i) => (i.id === inquiry.id ? { ...i, status } : i)));
      toast.success(`Inquiry marked ${status}.`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to update inquiry.");
    } finally {
      setBusy(false);
    }
  };

  const counts = useMemo(
    () => ({
      reviews: reviews.length,
      listingReviews: listingReviews.length,
      orders: orders.length,
      inquiries: inquiries.length,
    }),
    [reviews, listingReviews, orders, inquiries],
  );

  if (!isPlatformAdmin) return null;

  return (
    <div className="space-y-4">
      <DashboardHeader
        title="Marketplace moderation"
        badge={<Badge variant="secondary">Platform admin</Badge>}
        subtitle="Hide abusive reviews, resolve order payment states and triage inquiries across the public market"
        meta={`${counts[tab]} rows`}
        actions={
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading} className="gap-2">
            {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            Refresh
          </Button>
        }
      />

      <div className="flex flex-wrap gap-1.5">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={cn(
              "rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors",
              tab === t.id
                ? "border-primary/40 bg-primary/10 text-primary"
                : "border-border text-muted-foreground hover:bg-muted",
            )}
          >
            {t.label}
            <span className="ml-1.5 font-mono tabular-nums opacity-70">{counts[t.id]}</span>
          </button>
        ))}
      </div>

      {error ? <ErrorNotice tone="danger">{error}</ErrorNotice> : null}
      {loading ? (
        <Skeleton className="h-64 w-full" />
      ) : tab === "reviews" || tab === "listingReviews" ? (
        <div className="overflow-auto rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead className="w-[70px]">Rating</TableHead>
                <TableHead>Review</TableHead>
                <TableHead>Visibility</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(tab === "reviews" ? reviews : listingReviews).length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                    No reviews.
                  </TableCell>
                </TableRow>
              ) : (
                (tab === "reviews" ? reviews : listingReviews).map((r) => (
                  <TableRow key={r.id} className={cn(r.is_hidden && "opacity-50")}>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {formatDate(r.created_at)}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="text-xs">
                        {tab === "reviews" ? (r as MarketReviewAdminRow).kind : "listing"}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs tabular-nums">
                      {"rating" in r ? r.rating : "—"}/5
                    </TableCell>
                    <TableCell className="max-w-[360px] truncate text-xs" title={r.body ?? undefined}>
                      {r.body ?? "—"}
                    </TableCell>
                    <TableCell>
                      <Badge variant={r.is_hidden ? "destructive" : "default"} className="text-xs">
                        {r.is_hidden ? "Hidden" : "Visible"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 gap-1.5 px-2.5 text-xs"
                        disabled={busy}
                        onClick={() =>
                          void toggleReviewHidden(
                            tab === "reviews" ? "market_reviews" : "marketplace_listing_reviews",
                            r.id,
                            !r.is_hidden,
                          )
                        }
                      >
                        {r.is_hidden ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                        {r.is_hidden ? "Restore" : "Hide"}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      ) : tab === "orders" ? (
        <div className="overflow-auto rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Order</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead className="text-right">Fee</TableHead>
                <TableHead>Provider</TableHead>
                <TableHead>Payment status</TableHead>
                <TableHead className="w-[150px]">Set status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                    No orders.
                  </TableCell>
                </TableRow>
              ) : (
                orders.map((o) => (
                  <TableRow key={o.id}>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {formatDate(o.created_at)}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{o.id.slice(0, 8)}…</TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">
                      {Number(o.amount).toFixed(2)} {o.currency}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">
                      {Number(o.platform_fee_amount).toFixed(2)}
                    </TableCell>
                    <TableCell className="text-xs">{o.provider}</TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          o.payment_status === "paid"
                            ? "default"
                            : ["failed", "cancelled", "refunded", "disputed"].includes(o.payment_status)
                              ? "destructive"
                              : "secondary"
                        }
                        className="text-xs"
                      >
                        {o.payment_status}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Select
                        value={o.payment_status}
                        onValueChange={(value) => void changeOrderStatus(o, value)}
                        disabled={busy}
                      >
                        <SelectTrigger className="h-8 w-[130px] text-xs" aria-label="Order payment status">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {ORDER_STATUSES.map((s) => (
                            <SelectItem key={s} value={s} className="text-xs">
                              {s}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      ) : (
        <div className="overflow-auto rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>Requester</TableHead>
                <TableHead>Message</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-[150px]">Set status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {inquiries.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                    No inquiries.
                  </TableCell>
                </TableRow>
              ) : (
                inquiries.map((q) => (
                  <TableRow key={q.id}>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {formatDate(q.created_at)}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="text-xs">{q.kind}</Badge>
                    </TableCell>
                    <TableCell className="max-w-[180px] truncate text-xs" title={q.requester_email ?? undefined}>
                      {q.requester_name ?? "—"}
                    </TableCell>
                    <TableCell className="max-w-[320px] truncate text-xs" title={q.message ?? undefined}>
                      {q.message ?? "—"}
                    </TableCell>
                    <TableCell>
                      <Badge variant={q.status === "pending" ? "secondary" : "outline"} className="text-xs">
                        {q.status}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Select
                        value={q.status}
                        onValueChange={(value) => void changeInquiryStatus(q, value)}
                        disabled={busy}
                      >
                        <SelectTrigger className="h-8 w-[130px] text-xs" aria-label="Inquiry status">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {INQUIRY_STATUSES.map((s) => (
                            <SelectItem key={s} value={s} className="text-xs">
                              {s}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
