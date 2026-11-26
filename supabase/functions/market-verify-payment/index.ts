/**
 * Confirm a marketplace order from the exact Solana transfer instructions the
 * buyer submitted. Balance deltas are not proof of payment: they can be caused
 * by unrelated transfers in the same transaction.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { adminClient, corsHeaders, getCaller, json } from "../_shared/supabase.ts";

const SOLANA_CLUSTER =
  (Deno.env.get("SOLANA_CLUSTER") as "devnet" | "mainnet-beta" | "testnet") ??
    "devnet";
const DEFAULT_RPC_URL: Record<string, string> = {
  devnet: "https://api.devnet.solana.com",
  "mainnet-beta": "https://api.mainnet-beta.solana.com",
  testnet: "https://api.testnet.solana.com",
};
const RPC_URL = Deno.env.get("SOLANA_RPC_URL") ?? DEFAULT_RPC_URL[SOLANA_CLUSTER];
const FETCH_TIMEOUT_MS = 12_000;
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const TOKEN_PROGRAMS = new Set([
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
]);
const DEFAULT_USDC_MINT: Record<string, string> = {
  devnet: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  "mainnet-beta": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  testnet: "CpMah17kQEL2wqyMKt3mZBdTnZbkbfx4nqmQMFDP5vwp",
};
const USDC_MINT = Deno.env.get("SOLANA_USDC_MINT") ?? DEFAULT_USDC_MINT[SOLANA_CLUSTER];

interface ParsedInstruction {
  program?: string;
  programId?: string;
  parsed?: {
    type?: string;
    info?: Record<string, unknown>;
  };
}
interface TokenBalance {
  accountIndex: number;
  mint: string;
  owner?: string;
}
interface TransactionResult {
  meta?: {
    err?: unknown;
    preBalances?: number[];
    postBalances?: number[];
    preTokenBalances?: TokenBalance[];
    postTokenBalances?: TokenBalance[];
  } | null;
  transaction?: { message?: { instructions?: ParsedInstruction[] } } | null;
}

/** Convert a decimal token quote without passing through a floating point. */
export function toBaseUnits(amount: string, decimals: number): bigint | null {
  if (!/^\d+(\.\d+)?$/.test(amount) || !Number.isInteger(decimals) || decimals < 0) {
    return null;
  }
  const [whole, fraction = ""] = amount.split(".");
  if (fraction.length > decimals) return null;
  return BigInt(whole + fraction.padEnd(decimals, "0"));
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function tokenAccountOwner(
  entries: TokenBalance[] | undefined,
  accountIndex: unknown,
  mint: string,
): string | null {
  if (!Array.isArray(entries) || typeof accountIndex !== "number") return null;
  return entries.find((entry) => entry.accountIndex === accountIndex && entry.mint === mint)?.owner ?? null;
}

export function matchesListingIntent(
  order: { currency: string | null; amount: number | string },
  listing: { currency: string | null; price: number | string } | null,
  metadata: Record<string, unknown>,
): boolean {
  if (!listing) return false;
  const currency = (order.currency ?? "").trim().toUpperCase();
  const listingCurrency = (listing.currency ?? "").trim().toUpperCase();
  const metadataCurrency = typeof metadata.listing_currency === "string"
    ? metadata.listing_currency.trim().toUpperCase()
    : "";
  const amount = Number(order.amount);
  return ["SOL", "USDC"].includes(currency) && currency === listingCurrency &&
    metadataCurrency === listingCurrency && amount > 0 &&
    amount === Number(listing.price) && Number(metadata.listing_price) === amount;
}

/** Prove a system Transfer or SPL TransferChecked pays this order's intent. */
export function verifyTransfer(
  tx: TransactionResult,
  intent: { currency: string; amount: string; payer: string; destination: string },
): boolean {
  if (!intent.amount || !intent.payer || !intent.destination) return false;
  const expected = intent.currency === "SOL"
    ? toBaseUnits(intent.amount, 9)
    : intent.currency === "USDC" ? toBaseUnits(intent.amount, 6) : null;
  if (expected === null || expected <= 0n) return false;

  const instructions = tx.transaction?.message?.instructions;
  if (!Array.isArray(instructions)) return false;
  for (const ix of instructions) {
    const info = record(ix.parsed?.info);
    const type = ix.parsed?.type;
    if (type === "transfer" && ix.program === SYSTEM_PROGRAM) {
      const lamports = info.lamports;
      if (
        info.source === intent.payer && info.destination === intent.destination &&
        typeof lamports === "number" && Number.isSafeInteger(lamports) && lamports > 0 &&
        BigInt(lamports) >= expected
      ) return true;
    }
    if (type === "transferChecked" && typeof ix.programId === "string" && TOKEN_PROGRAMS.has(ix.programId)) {
      const accounts = Array.isArray(info.accounts) ? info.accounts : [];
      const tokenAmount = record(info.tokenAmount);
      const raw = typeof tokenAmount.amount === "string" ? tokenAmount.amount : "";
      if (
        intent.currency !== "USDC" || info.mint !== USDC_MINT ||
        info.authority !== intent.payer || accounts.length < 3 ||
        tokenAmount.decimals !== 6 || !/^\d+$/.test(raw)
      ) continue;
      const paid = BigInt(raw);
      if (paid < expected) continue;
      // Both accounts must be the buyer's source and the seller's destination;
      // an unrelated transfer or a return of the seller's own tokens is invalid.
      if (
        tokenAccountOwner(tx.meta?.preTokenBalances, accounts[0], USDC_MINT) === intent.payer &&
        tokenAccountOwner(tx.meta?.postTokenBalances, accounts[2], USDC_MINT) === intent.destination
      ) return true;
    }
  }
  return false;
}

/** Fail closed when membership cannot be read or is not active. */
export async function hasActiveBuyerMembership(
  client: SupabaseClient,
  userId: string,
  workspaceId: string,
): Promise<boolean> {
  const { data, error } = await client
    .from("workspace_members")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("user_id", userId)
    .eq("status", "active")
    .maybeSingle();
  return !error && data !== null;
}

function rpcCall(method: string, params: unknown[]): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  return fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: controller.signal,
  }).then((response) => {
    if (!response.ok) throw new Error(`Solana RPC failed (${response.status})`);
    return response.json();
  }).then((envelope: { result?: unknown; error?: { message?: string } }) => {
    if (envelope.error) throw new Error(envelope.error.message ?? "Solana RPC error");
    return envelope.result;
  }).finally(() => clearTimeout(timer));
}

function parseBody(value: unknown): { order_id: string } | null {
  if (!value || typeof value !== "object") return null;
  const orderId = (value as Record<string, unknown>).order_id;
  return typeof orderId === "string" && orderId.trim() !== ""
    ? { order_id: orderId.trim() }
    : null;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ verified: false, reason: "Use POST." }, 405);
  const body = parseBody(await request.json().catch(() => null));
  if (!body) return json({ verified: false, reason: "order_id is required." }, 400);

  const caller = await getCaller(request);
  if (!caller) return json({ verified: false, reason: "Sign in to confirm this payment." }, 401);
  const admin = adminClient();
  const { data: order, error: orderError } = await admin
    .from("marketplace_orders")
    .select("id, listing_id, listing_workspace_id, buyer_workspace_id, amount, currency, provider, external_payment_ref, payment_status, metadata")
    .eq("id", body.order_id)
    .maybeSingle();
  if (orderError) {
    console.error("market-verify-payment order lookup error", orderError);
    return json({ verified: false, reason: "Could not verify the payment right now — try again." }, 500);
  }
  if (!order) return json({ verified: false, reason: "That order was not found." }, 404);

  if (!await hasActiveBuyerMembership(admin, caller.id, order.buyer_workspace_id)) {
    return json({ verified: false, reason: "That order belongs to another workspace." }, 403);
  }
  if (order.payment_status === "completed") return json({ verified: true, status: "completed" });
  if (order.payment_status !== "submitted" || !order.external_payment_ref) {
    return json({ verified: false, reason: "No transaction has been submitted for this order yet." }, 409);
  }
  if (order.provider !== "solana") {
    return json({ verified: false, reason: "This order is not a Solana payment." }, 409);
  }

  const { data: listing, error: listingError } = await admin
    .from("marketplace_listings")
    .select("id, workspace_id, currency, price")
    .eq("id", order.listing_id)
    .maybeSingle();
  if (listingError) return json({ verified: false, reason: listingError.message }, 500);
  const currency = (order.currency ?? "").toUpperCase();
  const metadata = record(order.metadata);
  if (
    !listing || listing.id !== order.listing_id ||
    listing.workspace_id !== order.listing_workspace_id ||
    !matchesListingIntent(order, listing, metadata)
  ) {
    return json({ verified: false, reason: "The order does not match its Solana listing intent." }, 409);
  }

  const destination = metadata.seller_wallet_address;
  const payer = metadata.payer_wallet_address;
  if (typeof destination !== "string" || typeof payer !== "string") {
    return json({ verified: false, reason: "This order has no recorded payment intent." }, 409);
  }

  let tx: TransactionResult | null;
  try {
    tx = await rpcCall("getTransaction", [
      order.external_payment_ref,
      { commitment: "confirmed", maxSupportedTransactionVersion: 0, encoding: "jsonParsed" },
    ]) as TransactionResult | null;
  } catch (error) {
    return json({ verified: false, reason: error instanceof Error
      ? `Could not reach the Solana cluster: ${error.message}`
      : "Could not reach the Solana cluster." }, 502);
  }
  if (!tx) return json({ verified: false, reason: "The transaction is not confirmed yet. Try again shortly." }, 409);
  if (tx.meta?.err) return json({ verified: false, reason: "That transaction failed on chain." }, 409);

  if (!verifyTransfer(tx, { currency, amount: String(order.amount), payer, destination })) {
    return json({ verified: false, reason: `The transaction does not prove payment of ${order.amount} ${currency} from the recorded payer to the seller.` }, 409);
  }

  const { data: completed, error: updateError } = await admin
    .from("marketplace_orders")
    .update({ payment_status: "completed", updated_at: new Date().toISOString() })
    .eq("id", order.id)
    .eq("payment_status", "submitted")
    .select("id")
    .maybeSingle();
  if (updateError) return json({ verified: false, reason: updateError.message }, 500);
  if (!completed) {
    const { data: current } = await admin
      .from("marketplace_orders").select("payment_status").eq("id", order.id).maybeSingle();
    if (current?.payment_status === "completed") return json({ verified: true, status: "completed" });
    return json({ verified: false, reason: "The order changed while its payment was being verified." }, 409);
  }
  return json({ verified: true, status: "completed" });
});
