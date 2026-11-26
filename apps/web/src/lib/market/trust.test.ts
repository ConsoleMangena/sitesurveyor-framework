import { describe, expect, it } from "vitest";

import {
  averageRating,
  priceTrend,
  ratingBreakdown,
  searchMatchesListing,
} from "./trust.ts";

describe("averageRating", () => {
  it("averages and rounds to one decimal", () => {
    expect(averageRating([{ rating: 5 }, { rating: 4 }, { rating: 4 }])).toBe(4.3);
    expect(averageRating([])).toBeNull();
  });
});

describe("ratingBreakdown", () => {
  it("counts per star", () => {
    expect(ratingBreakdown([{ rating: 5 }, { rating: 5 }, { rating: 2 }])).toEqual({
      5: 2,
      4: 0,
      3: 0,
      2: 1,
      1: 0,
    });
  });
});

describe("priceTrend", () => {
  it("computes percent change oldest → newest", () => {
    const trend = priceTrend([
      { price: 100, changed_at: "2026-12-01T00:00:00Z" },
      { price: 80, changed_at: "2026-12-03T00:00:00Z" },
    ]);
    expect(trend).toEqual({ first: 100, last: 80, pctChange: -20, changes: 2 });
  });

  it("handles empty history", () => {
    expect(priceTrend([])).toEqual({ first: null, last: null, pctChange: null, changes: 0 });
  });
});

describe("searchMatchesListing", () => {
  const listing = { name: "Total Station Leica", description: "One year old", category: "instrument", type: "sale" };

  it("matches case-insensitively on any field", () => {
    expect(searchMatchesListing("leica", listing)).toBe(true);
    expect(searchMatchesListing("INSTRUMENT", listing)).toBe(true);
    expect(searchMatchesListing("year old", listing)).toBe(true);
    expect(searchMatchesListing("drone", listing)).toBe(false);
  });

  it("an empty query matches everything", () => {
    expect(searchMatchesListing("   ", listing)).toBe(true);
  });
});
