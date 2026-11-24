import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSolanaMarketFeed } from "./useSolanaMarketFeed.ts";

const mocks = vi.hoisted(() => ({ fetchSolanaMarket: vi.fn() }));

vi.mock("../data/solanaMarket.ts", () => ({
  EMPTY_MARKET_SNAPSHOT: {
    price: null,
    change24h: null,
    marketCap: null,
    volume24h: null,
    tvl: null,
    epoch: null,
    slot: null,
    blockHeight: null,
    updatedAt: 0,
  },
  fetchSolanaMarket: mocks.fetchSolanaMarket,
}));

const snapshot = {
  price: 140,
  change24h: 1,
  marketCap: 1,
  volume24h: 1,
  tvl: 1,
  epoch: 1,
  slot: 1,
  blockHeight: 1,
  updatedAt: 1,
};

beforeEach(() => {
  vi.useFakeTimers();
  mocks.fetchSolanaMarket.mockReset().mockResolvedValue(snapshot);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useSolanaMarketFeed", () => {
  it("does not request or poll while its section is disabled", async () => {
    const { rerender } = renderHook(
      ({ enabled }) => useSolanaMarketFeed({ enabled }),
      { initialProps: { enabled: false } },
    );

    await act(async () => {});
    expect(mocks.fetchSolanaMarket).not.toHaveBeenCalled();

    rerender({ enabled: true });
    await act(async () => {});
    expect(mocks.fetchSolanaMarket).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(mocks.fetchSolanaMarket).toHaveBeenCalledTimes(2);

    rerender({ enabled: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mocks.fetchSolanaMarket).toHaveBeenCalledTimes(2);
  });
});
