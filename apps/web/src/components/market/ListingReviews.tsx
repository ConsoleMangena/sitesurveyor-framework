import { useCallback, useMemo, useState } from "react";
import { Loader2, ShieldCheck, TrendingDown, TrendingUp } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import { useAsyncAction } from "../../hooks/useAsyncAction.ts";
import { cn } from "@/lib/utils.ts";
import { averageRating, priceTrend, ratingBreakdown } from "../../lib/market/trust.ts";
import {
  createListingReview,
  listCompletedOrdersForListing,
  listListingPriceHistory,
  listListingReviews,
  type CompletedOrderRef,
  type ListingPriceHistoryRow,
  type ListingReviewRow,
} from "../../lib/repositories/marketTrust.ts";
import { StarRow } from "./MarketReviews.tsx";

interface ListingReviewsProps {
  listingId: string;
  /** The signed-in user's workspace, needed to prove the right to review. */
  workspaceId: string | null;
}

/**
 * Verified-buyer reviews and price history for a marketplace listing: the
 * trust layer on the public market. Only a workspace with a completed order
 * for the listing can leave a review (enforced by RLS); the price trend comes
 * from the trigger-recorded history.
 */
export function ListingReviews({ listingId, workspaceId }: ListingReviewsProps) {
  const [reviews, setReviews] = useState<ListingReviewRow[]>([]);
  const [history, setHistory] = useState<ListingPriceHistoryRow[]>([]);
  const [orders, setOrders] = useState<CompletedOrderRef[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [rating, setRating] = useState(5);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [reviewRows, priceRows, orderRows] = await Promise.all([
        listListingReviews(listingId),
        listListingPriceHistory(listingId),
        workspaceId ? listCompletedOrdersForListing(workspaceId, listingId) : Promise.resolve([]),
      ]);
      setReviews(reviewRows);
      setHistory(priceRows);
      setOrders(orderRows);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load reviews.");
    } finally {
      setLoading(false);
    }
  }, [listingId, workspaceId]);

  useAsyncAction(load, [load]);

  const average = useMemo(() => averageRating(reviews), [reviews]);
  const breakdown = useMemo(() => ratingBreakdown(reviews), [reviews]);
  const trend = useMemo(() => priceTrend(history), [history]);

  async function submitReview() {
    if (!workspaceId || orders.length === 0) return;
    setSubmitting(true);
    try {
      await createListingReview({
        listingId,
        orderId: orders[0].id,
        workspaceId,
        rating,
        title,
        body,
      });
      toast.success("Thank you — your review is published.");
      setFormOpen(false);
      setTitle("");
      setBody("");
      setRating(5);
      await load();
    } catch (cause) {
      toast.error(
        cause instanceof Error && cause.message.includes("duplicate")
          ? "You already reviewed this purchase."
          : "Could not save your review. Try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section aria-label="Reviews and price history" className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-semibold text-foreground">Buyer reviews</h3>
        {average !== null ? (
          <span className="inline-flex items-center gap-1.5 text-sm">
            <StarRow value={Math.round(average)} />
            <span className="font-semibold tabular-nums">{average.toFixed(1)}</span>
            <span className="text-xs text-muted-foreground">
              ({reviews.length} verified review{reviews.length === 1 ? "" : "s"})
            </span>
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">No reviews yet</span>
        )}
        {trend.changes > 0 && trend.pctChange !== null ? (
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]",
              trend.pctChange < 0
                ? "border-success/40 text-success"
                : trend.pctChange > 0
                  ? "border-warning/40 text-warning"
                  : "border-border text-muted-foreground",
            )}
            title={`${trend.changes} price change${trend.changes === 1 ? "" : "s"} recorded`}
          >
            {trend.pctChange < 0 ? (
              <TrendingDown className="size-3" aria-hidden="true" />
            ) : trend.pctChange > 0 ? (
              <TrendingUp className="size-3" aria-hidden="true" />
            ) : null}
            {trend.pctChange > 0 ? "+" : ""}
            {trend.pctChange}% since first price
          </span>
        ) : null}
      </div>

      {reviews.length > 0 ? (
        <div className="space-y-1.5" aria-label="Rating breakdown">
          {[5, 4, 3, 2, 1].map((star) => {
            const count = breakdown[star] ?? 0;
            const pct = reviews.length === 0 ? 0 : (count / reviews.length) * 100;
            return (
              <div key={star} className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <span className="w-6 tabular-nums">{star}★</span>
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-warning" style={{ width: `${pct}%` }} />
                </div>
                <span className="w-6 text-right tabular-nums">{count}</span>
              </div>
            );
          })}
        </div>
      ) : null}

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground" aria-busy="true">
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> Loading reviews…
        </div>
      ) : error ? (
        <p role="alert" className="text-xs text-destructive">{error}</p>
      ) : null}

      <ul className="space-y-2">
        {reviews.map((review) => (
          <li key={review.id} className="rounded-lg border border-border bg-card px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                <ShieldCheck className="size-3.5 text-success" aria-hidden="true" />
                Verified buyer
                <StarRow value={review.rating} className="ml-1" />
              </span>
              <span className="text-[11px] text-muted-foreground">
                {new Date(review.created_at).toLocaleDateString(undefined, { dateStyle: "medium" })}
              </span>
            </div>
            {review.title ? (
              <p className="mt-1 text-sm font-medium text-foreground">{review.title}</p>
            ) : null}
            {review.body ? (
              <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">{review.body}</p>
            ) : null}
          </li>
        ))}
      </ul>

      {workspaceId && orders.length > 0 && !formOpen ? (
        <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5" onClick={() => setFormOpen(true)}>
          <ShieldCheck className="size-3.5" aria-hidden="true" />
          Write a verified review
        </Button>
      ) : null}

      {formOpen ? (
        <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3">
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">Your rating:</span>
            <button
              type="button"
              aria-label={`Rate ${rating} of 5`}
              onClick={() => setRating((r) => (r === 1 ? 5 : r - 1))}
              className="focus-visible:outline-none"
            >
              <StarRow value={rating} />
            </button>
          </div>
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Review title (optional)"
            maxLength={120}
            aria-label="Review title"
          />
          <Textarea
            value={body}
            onChange={(event) => setBody(event.target.value)}
            placeholder="What did you buy it for? How was it?"
            rows={3}
            maxLength={1000}
            aria-label="Review body"
          />
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="h-8"
              disabled={submitting || !body.trim()}
              onClick={() => void submitReview()}
            >
              {submitting ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
              Publish review
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8"
              onClick={() => setFormOpen(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
