import { describe, expect, it } from "vitest";
import { computeNextState, type ReactionState } from "./useMarketReactions.ts";

const empty: ReactionState = { counts: {}, mine: null };

describe("computeNextState", () => {
  it("adds a like to an untouched item", () => {
    const next = computeNextState(empty, "like");
    expect(next).toEqual({ counts: { like: 1 }, mine: "like" });
  });

  it("switches reactions without double counting", () => {
    const liked = computeNextState(empty, "like");
    const next = computeNextState(liked, "love");
    expect(next).toEqual({ counts: { love: 1 }, mine: "love" });
  });

  it("toggles the same reaction off and drops zero counts", () => {
    const liked = computeNextState(empty, "like");
    const off = computeNextState(liked, "like");
    expect(off).toEqual({ counts: {}, mine: null });
  });

  it("keeps other people's counts when toggling", () => {
    const prev: ReactionState = { counts: { like: 5, fire: 2 }, mine: "like" };
    const off = computeNextState(prev, "like");
    expect(off.counts).toEqual({ like: 4, fire: 2 });
    expect(off.mine).toBeNull();
  });
});
