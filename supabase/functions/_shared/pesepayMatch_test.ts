import { assertEquals } from "jsr:@std/assert@1";

import { invoicePaymentProblem } from "./pesepayMatch.ts";

const INVOICE = { total: 250, currency_code: "USD" };

Deno.test("an exact amount and currency is accepted", () => {
  assertEquals(
    invoicePaymentProblem({ amountDetails: { amount: 250, currencyCode: "USD" } }, INVOICE),
    null,
  );
});

Deno.test("a rounded provider amount within a cent is accepted", () => {
  assertEquals(
    invoicePaymentProblem({ amountDetails: { amount: 250.004, currencyCode: "USD" } }, INVOICE),
    null,
  );
});

Deno.test("a short payment is refused and quotes both amounts", () => {
  const problem = invoicePaymentProblem(
    { amountDetails: { amount: 240, currencyCode: "USD" } },
    INVOICE,
  );
  assertEquals(problem?.includes("240"), true);
  assertEquals(problem?.includes("250"), true);
});

Deno.test("the wrong currency is refused even when the number matches", () => {
  const problem = invoicePaymentProblem(
    { amountDetails: { amount: 250, currencyCode: "ZWL" } },
    INVOICE,
  );
  assertEquals(problem?.includes("ZWL"), true);
  assertEquals(problem?.includes("USD"), true);
});

Deno.test("a missing amount is refused rather than assumed", () => {
  assertEquals(
    invoicePaymentProblem({}, INVOICE)?.includes("did not report an amount"),
    true,
  );
  assertEquals(
    invoicePaymentProblem({ amountDetails: { currencyCode: "USD" } }, INVOICE)?.includes("did not report an amount"),
    true,
  );
});

Deno.test("an unreadable invoice total is refused", () => {
  assertEquals(
    invoicePaymentProblem(
      { amountDetails: { amount: 10, currencyCode: "USD" } },
      { total: "not-a-number", currency_code: "USD" },
    )?.includes("no readable total"),
    true,
  );
});

Deno.test("a string total from the database still matches", () => {
  assertEquals(
    invoicePaymentProblem(
      { amountDetails: { amount: 250, currencyCode: "USD" } },
      { total: "250.00", currency_code: "USD" },
    ),
    null,
  );
});
