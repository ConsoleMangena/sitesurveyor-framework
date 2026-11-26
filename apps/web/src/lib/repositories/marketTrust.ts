import { supabase } from "../supabase/client.ts";

/**
 * Marketplace trust data: verified-buyer listing reviews, listing price
 * history, and saved-search alert flags (tables from migration
 * 20261208000000_marketplace_trust.sql).
 */

export interface ListingReviewRow {
  id: string;
  listing_id: string;
  order_id: string;
  reviewer_workspace_id: string;
  rating: number;
  title: string;
  body: string;
  created_at: string;
}

export interface ListingPriceHistoryRow {
  id: string;
  listing_id: string;
  price: number;
  currency: string;
  changed_at: string;
}

export interface CompletedOrderRef {
  id: string;
  listing_id: string;
  amount: number;
  currency: string;
  created_at: string;
}

/** Public: every review of a listing, newest first. */
export async function listListingReviews(listingId: string): Promise<ListingReviewRow[]> {
  const { data, error } = await supabase
    .from("marketplace_listing_reviews")
    .select("id, listing_id, order_id, reviewer_workspace_id, rating, title, body, created_at")
    .eq("listing_id", listingId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as ListingReviewRow[];
}

/** Public: price changes of a listing, newest first. */
export async function listListingPriceHistory(listingId: string): Promise<ListingPriceHistoryRow[]> {
  const { data, error } = await supabase
    .from("marketplace_listing_price_history")
    .select("id, listing_id, price, currency, changed_at")
    .eq("listing_id", listingId)
    .order("changed_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).map((row) => ({
    ...row,
    price: Number(row.price),
  })) as ListingPriceHistoryRow[];
}

/** The caller's workspace's completed orders for a listing — the right to review. */
export async function listCompletedOrdersForListing(
  workspaceId: string,
  listingId: string,
): Promise<CompletedOrderRef[]> {
  const { data, error } = await supabase
    .from("marketplace_orders")
    .select("id, listing_id, amount, currency, created_at")
    .eq("buyer_workspace_id", workspaceId)
    .eq("listing_id", listingId)
    .eq("payment_status", "completed");
  if (error) throw error;
  return (data ?? []) as CompletedOrderRef[];
}

/**
 * Creates the one review a completed order allows. RLS proves the order is a
 * completed purchase by the caller's workspace; the unique(order_id)
 * constraint makes a second attempt fail loudly.
 */
export async function createListingReview(input: {
  listingId: string;
  orderId: string;
  workspaceId: string;
  rating: number;
  title: string;
  body: string;
}): Promise<ListingReviewRow> {
  const { data, error } = await supabase
    .from("marketplace_listing_reviews")
    .insert({
      listing_id: input.listingId,
      order_id: input.orderId,
      reviewer_workspace_id: input.workspaceId,
      rating: input.rating,
      title: input.title.trim(),
      body: input.body.trim(),
    })
    .select("id, listing_id, order_id, reviewer_workspace_id, rating, title, body, created_at")
    .single();
  if (error) throw error;
  return data as ListingReviewRow;
}

/** Turns new-listing alerts on/off for a saved search. */
export async function setSavedSearchNotify(id: string, notify: boolean): Promise<void> {
  const { error } = await supabase
    .from("market_saved_searches")
    .update({ notify_on_match: notify })
    .eq("id", id);
  if (error) throw error;
}
