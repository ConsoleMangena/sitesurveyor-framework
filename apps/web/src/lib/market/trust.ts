/**
 * Marketplace trust helpers: rating summaries over verified-buyer reviews,
 * price-history trend, and client-side saved-search matching (mirrors the SQL
 * ILIKE in migration 20261208000000). Pure and unit-tested.
 */

export interface TrustReview {
  rating: number;
}

/** Mean rating rounded to one decimal; null when there are no reviews. */
export function averageRating(reviews: readonly TrustReview[]): number | null {
  if (reviews.length === 0) return null;
  const mean = reviews.reduce((s, r) => s + r.rating, 0) / reviews.length;
  return Math.round(mean * 10) / 10;
}

/** Count per star value, 5 → 1. */
export function ratingBreakdown(reviews: readonly TrustReview[]): Record<number, number> {
  const out: Record<number, number> = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  for (const r of reviews) {
    if (r.rating >= 1 && r.rating <= 5) out[Math.round(r.rating)] = (out[Math.round(r.rating)] ?? 0) + 1;
  }
  return out;
}

export interface PricePoint {
  price: number;
  changed_at: string;
}

export interface PriceTrend {
  /** Oldest recorded price (or null when no history). */
  first: number | null;
  last: number | null;
  /** Percent change first → last; positive means the price went up. */
  pctChange: number | null;
  changes: number;
}

/** Trend over the price history, oldest first. */
export function priceTrend(history: readonly PricePoint[]): PriceTrend {
  const ordered = [...history].sort((a, b) =>
    a.changed_at < b.changed_at ? -1 : a.changed_at > b.changed_at ? 1 : 0,
  );
  if (ordered.length === 0) return { first: null, last: null, pctChange: null, changes: 0 };
  const first = ordered[0].price;
  const last = ordered[ordered.length - 1].price;
  return {
    first,
    last,
    pctChange: first !== 0 ? Math.round(((last - first) / first) * 1000) / 10 : null,
    changes: ordered.length,
  };
}

/** True when the listing matches the saved-search query (case-insensitive substring). */
export function searchMatchesListing(
  query: string,
  listing: { name: string; description?: string | null; category?: string | null; type?: string | null },
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true; // an empty saved search matches everything
  return [listing.name, listing.description ?? "", listing.category ?? "", listing.type ?? ""].some((field) =>
    field.toLowerCase().includes(q),
  );
}
