/**
 * Promo codes: admin-created codes users redeem for workspace AI credits.
 *
 * Users redeem via `redeem_promo_code` (credits the caller's workspace through
 * the ledger); platform admins manage codes via the `admin_*` RPCs. All
 * enforced server-side by the promo_codes migration.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "../supabase/client.ts";

const db = supabase as unknown as SupabaseClient;

export interface PromoCodeRow {
  id: string;
  code: string;
  label: string | null;
  credits: number;
  max_redemptions: number | null;
  per_user_limit: number;
  active: boolean;
  starts_at: string | null;
  expires_at: string | null;
  created_at: string;
  redemption_count: number;
}

export interface PromoRedemptionRow {
  id: string;
  user_id: string;
  workspace_id: string;
  credits: number;
  created_at: string;
}

/** Redeem a promo code for the signed-in user's workspace. */
export async function redeemPromoCode(code: string): Promise<{ code: string; credits: number }> {
  const { data, error } = await db.rpc("redeem_promo_code", { p_code: code.trim() });
  if (error) throw new Error(error.message.replace(/^.*?:\s*/, "") || error.message);
  const row = (data as { code: string; credits: number; workspace_id: string }[] | null)?.[0];
  if (!row) throw new Error("That promo code could not be redeemed.");
  return { code: row.code, credits: Number(row.credits) };
}

export async function adminListPromoCodes(): Promise<PromoCodeRow[]> {
  const { data, error } = await db.rpc("admin_list_promo_codes");
  if (error) throw error;
  return ((data ?? []) as PromoCodeRow[]).map((row) => ({
    ...row,
    credits: Number(row.credits),
    redemption_count: Number(row.redemption_count),
  }));
}

export async function adminCreatePromoCode(input: {
  code: string;
  credits: number;
  label?: string;
  maxRedemptions?: number | null;
  perUserLimit?: number;
  expiresAt?: string | null;
}): Promise<string> {
  const { data, error } = await db.rpc("admin_create_promo_code", {
    p_code: input.code,
    p_credits: input.credits,
    p_label: input.label ?? null,
    p_max_redemptions: input.maxRedemptions ?? null,
    p_per_user_limit: input.perUserLimit ?? 1,
    p_expires_at: input.expiresAt ?? null,
  });
  if (error) throw new Error(error.message.replace(/^.*?:\s*/, "") || error.message);
  return data as string;
}

export async function adminSetPromoCodeActive(id: string, active: boolean): Promise<void> {
  const { error } = await db.rpc("admin_set_promo_code_active", {
    p_promo_code_id: id,
    p_active: active,
  });
  if (error) throw error;
}

export async function adminListPromoRedemptions(promoCodeId: string): Promise<PromoRedemptionRow[]> {
  const { data, error } = await db.rpc("admin_list_promo_redemptions", { p_promo_code_id: promoCodeId });
  if (error) throw error;
  return ((data ?? []) as PromoRedemptionRow[]).map((row) => ({
    ...row,
    credits: Number(row.credits),
  }));
}
