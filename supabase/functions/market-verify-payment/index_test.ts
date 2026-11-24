import { assertEquals } from "jsr:@std/assert@1";
import { createClient } from "npm:@supabase/supabase-js@2";
import { hasActiveBuyerMembership, matchesListingIntent, toBaseUnits, verifyTransfer } from "./index.ts";

const PAYER = "BuyerWallet1111111111111111111111111111";
const SELLER = "SellerWallet11111111111111111111111111";
const USDC_MINT = Deno.env.get("SOLANA_USDC_MINT") ??
  "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const intent = { currency: "USDC", amount: "250.25", payer: PAYER, destination: SELLER };

function tokenTx(overrides: Record<string, unknown> = {}) {
  return {
    meta: {
      preTokenBalances: [{ accountIndex: 0, mint: USDC_MINT, owner: PAYER }],
      postTokenBalances: [{ accountIndex: 2, mint: USDC_MINT, owner: SELLER }],
    },
    transaction: { message: { instructions: [{
      programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      parsed: {
        type: "transferChecked",
        info: {
          accounts: [0, 1, 2, 3],
          authority: PAYER,
          mint: USDC_MINT,
          tokenAmount: { amount: "250250000", decimals: 6 },
          ...overrides,
        },
      },
    }] } },
  };
}

function solTx(lamports: unknown = 1_250_000_000, source: string = PAYER) {
  return { transaction: { message: { instructions: [{
    program: "11111111111111111111111111111111",
    parsed: { type: "transfer", info: { source, destination: SELLER, lamports } },
  }] } } };
}

Deno.test("decimal amounts are converted exactly to token base units", () => {
  assertEquals(toBaseUnits("250.25", 6), 250_250_000n);
  assertEquals(toBaseUnits("1.000000001", 9), 1_000_000_001n);
  assertEquals(toBaseUnits("0.0000001", 6), null);
  assertEquals(toBaseUnits("-1", 6), null);
  assertEquals(toBaseUnits("", 6), null);
});

Deno.test("SOL verifies an actual system transfer from the recorded payer", () => {
  assertEquals(verifyTransfer(solTx(), { ...intent, currency: "SOL", amount: "1.25" }), true);
});

Deno.test("SOL rejects another payer, insufficient amounts and non-parsed data", () => {
  const sol = { ...intent, currency: "SOL", amount: "1.25" };
  assertEquals(verifyTransfer(solTx(1_250_000_000, SELLER), sol), false);
  assertEquals(verifyTransfer(solTx(1_249_999_999), sol), false);
  assertEquals(verifyTransfer(solTx("1250000000"), sol), false);
  assertEquals(verifyTransfer({ meta: { preBalances: [0], postBalances: [1_250_000_000] } }, sol), false);
});

Deno.test("USDC verifies TransferChecked amount, mint, authority and token account owners", () => {
  assertEquals(verifyTransfer(tokenTx(), intent), true);
});

Deno.test("USDC fails closed when any part of the transfer intent differs", () => {
  for (const override of [
    { authority: SELLER },
    { mint: SELLER },
    { tokenAmount: { amount: "250249999", decimals: 6 } },
    { tokenAmount: { amount: "250250000", decimals: 9 } },
    { tokenAmount: { amount: "not-a-number", decimals: 6 } },
  ]) {
    assertEquals(verifyTransfer(tokenTx(override), intent), false);
  }
  const wrongSource = tokenTx();
  wrongSource.meta.preTokenBalances[0].owner = SELLER;
  assertEquals(verifyTransfer(wrongSource, intent), false);
  const wrongDestination = tokenTx();
  wrongDestination.meta.postTokenBalances[0].owner = PAYER;
  assertEquals(verifyTransfer(wrongDestination, intent), false);
});

Deno.test("unsupported currencies and missing parsed instructions never verify", () => {
  assertEquals(verifyTransfer(tokenTx(), { ...intent, currency: "USD" }), false);
  assertEquals(verifyTransfer({ transaction: { message: { instructions: [] } } }, intent), false);
  assertEquals(verifyTransfer({}, intent), false);
});

Deno.test("order denomination and amount must match the current listing", () => {
  const order = { currency: "USDC", amount: "250.25" };
  const listing = { currency: "USDC", price: 250.25 };
  const metadata = { listing_currency: "USDC", listing_price: 250.25 };
  assertEquals(matchesListingIntent(order, listing, metadata), true);
  assertEquals(matchesListingIntent({ ...order, currency: "SOL" }, listing, metadata), false);
  assertEquals(matchesListingIntent({ ...order, amount: 250 }, listing, metadata), false);
  assertEquals(matchesListingIntent(order, { ...listing, price: 250 }, metadata), false);
  assertEquals(matchesListingIntent(order, { ...listing, currency: "USD" }, metadata), false);
  assertEquals(matchesListingIntent(order, null, metadata), false);
});

Deno.test("active buyer membership requires the active row and ignores lookup errors", async () => {
  for (const [rows, status, expected] of [
    [[{ id: "membership" }], 200, true],
    [[], 200, false],
    [[{ id: "membership" }], 500, false],
  ] as const) {
    const client = createClient("https://survey.test", "test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async (input) => {
        const url = new URL(String(input));
        assertEquals(url.searchParams.get("workspace_id"), "eq.buyer-workspace");
        assertEquals(url.searchParams.get("user_id"), "eq.buyer-user");
        assertEquals(url.searchParams.get("status"), "eq.active");
        return new Response(JSON.stringify(rows), {
          status, headers: { "Content-Type": "application/json" },
        });
      } },
    });
    assertEquals(await hasActiveBuyerMembership(client, "buyer-user", "buyer-workspace"), expected);
  }
});
