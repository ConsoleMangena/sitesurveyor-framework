import { useCallback, useSyncExternalStore } from "react";
import {
  fetchMyReactions,
  fetchReactionCounts,
  setMarketReaction,
  type MarketReactionKind,
  type Reaction,
  type ReactionCounts,
} from "../repositories/marketReactions.ts";

export interface ReactionState {
  counts: ReactionCounts;
  mine: Reaction | null;
}

const EMPTY: ReactionState = { counts: {}, mine: null };

const store = new Map<string, ReactionState>();
const listeners = new Set<() => void>();

function keyOf(kind: MarketReactionKind, id: string): string {
  return `${kind}:${id}`;
}

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(kind: MarketReactionKind, id: string): ReactionState {
  return store.get(keyOf(kind, id)) ?? EMPTY;
}

/** Pure state transition for a toggle, exported for tests. */
export function computeNextState(prev: ReactionState, reaction: Reaction): ReactionState {
  const nextMine = prev.mine === reaction ? null : reaction;
  const counts = { ...prev.counts };
  if (prev.mine) {
    counts[prev.mine] = Math.max(0, (counts[prev.mine] ?? 1) - 1);
    if (counts[prev.mine] === 0) delete counts[prev.mine];
  }
  if (nextMine) {
    counts[nextMine] = (counts[nextMine] ?? 0) + 1;
  }
  return { counts, mine: nextMine };
}

/** Loads counts + the visitor's own reactions for a batch of items. */
export function prefetchMarketReactions(kind: MarketReactionKind, ids: string[]): void {
  if (ids.length === 0) return;
  void (async () => {
    try {
      const [counts, mine] = await Promise.all([
        fetchReactionCounts(kind, ids),
        fetchMyReactions(kind, ids),
      ]);
      for (const id of ids) {
        store.set(keyOf(kind, id), {
          counts: counts.get(id) ?? {},
          mine: mine.get(id) ?? null,
        });
      }
      emit();
    } catch {
      /* counts are decorative — a failed prefetch just leaves zeros */
    }
  })();
}

export function useMarketReactions(kind: MarketReactionKind, id: string): ReactionState & {
  toggle: (reaction: Reaction) => Promise<void>;
  total: number;
} {
  const state = useSyncExternalStore(
    subscribe,
    () => getSnapshot(kind, id),
    () => EMPTY,
  );

  const toggle = useCallback(
    async (reaction: Reaction) => {
      const key = keyOf(kind, id);
      const prev = store.get(key) ?? EMPTY;
      const next = computeNextState(prev, reaction);
      store.set(key, next);
      emit();
      try {
        await setMarketReaction(kind, id, next.mine);
        // Re-read this item so the badge matches the server exactly.
        const [counts, mine] = await Promise.all([
          fetchReactionCounts(kind, [id]),
          fetchMyReactions(kind, [id]),
        ]);
        store.set(key, { counts: counts.get(id) ?? {}, mine: mine.get(id) ?? null });
        emit();
      } catch (error) {
        store.set(key, prev);
        emit();
        throw error;
      }
    },
    [kind, id],
  );

  const total = Object.values(state.counts).reduce((sum, n) => sum + n, 0);
  return { ...state, toggle, total };
}
