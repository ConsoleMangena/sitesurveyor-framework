/**
 * The amount rule for invoice payments, in one testable place.
 *
 * Both the provider callback and the return-from-checkout confirmation settle
 * an invoice through this check, so a payment can never mark an invoice paid
 * for a different amount or currency than the invoice asks for. Pure: the
 * caller passes what the provider reported and what the invoice says.
 */

export interface ProviderAmount {
  amountDetails?: { amount?: number; currencyCode?: string };
}

export interface InvoiceTerms {
  total: number | string;
  currency_code: string;
}

const TOLERANCE = 0.01;

/**
 * Why the payment does not match the invoice, or null when it does.
 *
 * The message is our own sentence (it quotes the two amounts, nothing the
 * provider returned verbatim), so it is safe to show next to the invoice.
 */
export function invoicePaymentProblem(
  verified: ProviderAmount,
  invoice: InvoiceTerms,
): string | null {
  const amount = verified.amountDetails?.amount;
  const currency = verified.amountDetails?.currencyCode;
  if (typeof amount !== "number" || Number.isNaN(amount)) {
    return "the provider did not report an amount for this payment";
  }
  const total = Number(invoice.total);
  if (!Number.isFinite(total)) {
    return "the invoice has no readable total";
  }
  if (Math.abs(amount - total) > TOLERANCE) {
    return `the provider reported ${amount} ${currency ?? ""}, but the invoice is ${total} ${invoice.currency_code}`;
  }
  if (currency !== invoice.currency_code) {
    return `the provider reported ${currency ?? "no currency"}, but the invoice is in ${invoice.currency_code}`;
  }
  return null;
}
