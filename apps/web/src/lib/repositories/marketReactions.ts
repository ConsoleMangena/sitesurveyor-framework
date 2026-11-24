import { getCurrentUser } from "../auth/session.ts";
import { supabase } from "../supabase/client.ts";
import type { MarketDotKind } from "../../components/market/marketDots.ts";

export type MarketReactionKind = MarketDotKind;

export const REACTIONS = ["like", "love", "fire", "clap", "wow"] as const;
export type Reaction = (typeof REACTIONS)[number];

export const REACTION_EMOJI: Record<Reaction, string> = {
  like: "👍",
  love: "❤️",
  fire: "🔥",
  clap: "👏",
  wow: "😮",
};

const ANON_KEY_STORAGE = "sitesurveyor-market-anon";

/** Stable per-browser key so anonymous visitors keep one reaction per item. */
export function getAnonKey(): string {
  try {
    let key = window.localStorage.getItem(ANON_KEY_STORAGE);
    if (!key) {
      key =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `anon-${Math.random().toString(36).slice(2)}`;
      window.localStorage.setItem(ANON_KEY_STORAGE, key);
    }
    return key;
  } catch {
    return "anon-fallback";
  }
}

export type ReactionCounts = Record<string, number>;

/** Tallies per item id for one kind, e.g. { "listing-1": { like: 4, love: 1 } }. */
export async function fetchReactionCounts(
  kind: MarketReactionKind,
  ids: string[],
): Promise<Map<string, ReactionCounts>> {
  const result = new Map<string, ReactionCounts>();
  if (ids.length === 0) return result;
  const { data, error } = await supabase
    .from("market_reaction_counts")
    .select("target_id, reaction, count")
    .eq("target_kind", kind)
    .in("target_id", ids);
  if (error) throw error;
  for (const row of data ?? []) {
    if (!row.reaction || !row.target_id) continue;
    const bucket = result.get(row.target_id) ?? {};
    bucket[row.reaction] = Number(row.count ?? 0);
    result.set(row.target_id, bucket);
  }
  return result;
}

/** The current visitor's own reaction per item id. */
export async function fetchMyReactions(
  kind: MarketReactionKind,
  ids: string[],
): Promise<Map<string, Reaction>> {
  const result = new Map<string, Reaction>();
  if (ids.length === 0) return result;
  const user = await getCurrentUser();
  const anonKey = getAnonKey();
  let query = supabase
    .from("market_reactions")
    .select("target_id, reaction, user_id, anon_key")
    .eq("target_kind", kind)
    .in("target_id", ids);
  if (user) {
    query = query.eq("user_id", user.id);
  } else {
    query = query.eq("anon_key", anonKey);
  }
  const { data, error } = await query;
  if (error) throw error;
  for (const row of data ?? []) {
    if (REACTIONS.includes(row.reaction as Reaction)) {
      result.set(row.target_id, row.reaction as Reaction);
    }
  }
  return result;
}

/**
 * Sets the visitor's reaction on an item, or clears it when `reaction` is null
 * (or equals the current one — the UI passes null for that). Toggle is
 * delete-then-insert so the unique indexes are the only guard needed.
 */
export async function setMarketReaction(
  kind: MarketReactionKind,
  targetId: string,
  reaction: Reaction | null,
): Promise<void> {
  const user = await getCurrentUser();
  const anonKey = user ? null : getAnonKey();

  let deleteQuery = supabase
    .from("market_reactions")
    .delete()
    .eq("target_kind", kind)
    .eq("target_id", targetId);
  deleteQuery = user
    ? deleteQuery.eq("user_id", user.id)
    : deleteQuery.eq("anon_key", anonKey ?? "");
  const { error: deleteError } = await deleteQuery;
  if (deleteError) throw deleteError;

  if (!reaction) return;

  const { error: insertError } = await supabase.from("market_reactions").insert({
    target_kind: kind,
    target_id: targetId,
    user_id: user?.id ?? null,
    anon_key: anonKey,
    reaction,
  });
  if (insertError) throw insertError;
}
