import { adminClient, corsHeaders, getCaller, json } from "../_shared/supabase.ts";
import { invoicePaymentProblem } from "../_shared/pesepayMatch.ts";

const PESEPAY_PRODUCTION_URL = "https://api.pesepay.com/api/payments-engine/v1";
const PESEPAY_SANDBOX_URL = "https://api.test.sandbox.pesepay.com/payments-engine/v1";

/**
 * The Origin header is client-controlled, so it must never be trusted as a
 * redirect target (open redirect). Only origins on the allowlist — APP_URL plus
 * any extra ALLOWED_ORIGINS (comma-separated) — are used; anything else falls
 * back to APP_URL.
 */
function allowedOrigin(req: Request): string {
  const fallback = Deno.env.get("APP_URL") || "https://localhost";
  const allowlist = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const candidates = [fallback, ...allowlist];
  const origin = req.headers.get("origin")?.trim();
  if (origin) {
    try {
      const parsed = new URL(origin).origin;
      if (candidates.some((candidate) => new URL(candidate).origin === parsed)) {
        return parsed;
      }
    } catch {
      // fall through to the fallback
    }
  }
  return fallback;
}

type Transaction = {
  referenceNumber?: string;
  redirectUrl?: string;
  transactionStatus?: string;
  amountDetails?: { amount?: number; currencyCode?: string };
};

type OrderKind = "deposit" | "storage_purchase" | "ai_credit_purchase" | "invoice_payment";

type OrderTransaction = {
  id: string;
  wallet_id: string;
  workspace_id: string;
  user_id: string;
  kind: OrderKind;
  status: string;
  amount: number;
  currency_code: string;
  pesepay_reference: string | null;
  package_id: string | null;
};

type BillingPackage = {
  id: string;
  kind: "ai_credits" | "storage";
  label: string;
  credits: number | null;
  storage_mb: number | null;
  duration_days: number | null;
  amount: number;
  currency_code: string;
  estimated_infrastructure_cost: number;
  estimated_payment_fee: number;
};

const PACKAGE_SELECT =
  "id, kind, label, credits, storage_mb, duration_days, amount, currency_code, estimated_infrastructure_cost, estimated_payment_fee";

const ORDER_SELECT =
  "id, wallet_id, workspace_id, user_id, kind, status, amount, currency_code, pesepay_reference, package_id";

type CheckoutInput = {
  amount: number;
  currencyCode: string;
  reasonForPayment: string;
  merchantReference: string;
  returnUrl: string;
};

function requireKey(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`${name} is not configured`);
  return value;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): ArrayBuffer {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function encrypt(value: unknown, keyText: string): Promise<string> {
  const keyBytes = new TextEncoder().encode(keyText);
  const iv = keyBytes.slice(0, 16);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-CBC", false, ["encrypt"]);
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-CBC", iv },
    key,
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return bytesToBase64(new Uint8Array(encrypted));
}

async function decrypt(payload: string, keyText: string): Promise<Transaction> {
  const keyBytes = new TextEncoder().encode(keyText);
  const iv = keyBytes.slice(0, 16);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-CBC", false, ["decrypt"]);
  const decrypted = await crypto.subtle.decrypt({ name: "AES-CBC", iv }, key, base64ToBytes(payload));
  return JSON.parse(new TextDecoder().decode(decrypted)) as Transaction;
}

function apiBase(): string {
  return Deno.env.get("PESEPAY_ENVIRONMENT") === "production"
    ? PESEPAY_PRODUCTION_URL
    : PESEPAY_SANDBOX_URL;
}

async function pesepayRequest(
  path: string,
  init: RequestInit,
  encryptionKey: string,
): Promise<Transaction> {
  const response = await fetch(`${apiBase()}${path}`, {
    ...init,
    headers: {
      authorization: requireKey("PESEPAY_INTEGRATION_KEY"),
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const body = await response.json() as { payload?: string; message?: string };
  if (!response.ok || !body.payload) {
    throw new Error(body.message || `Pesepay request failed (${response.status})`);
  }
  return decrypt(body.payload, encryptionKey);
}

async function createCheckout(input: CheckoutInput): Promise<Transaction> {
  const encryptionKey = requireKey("PESEPAY_ENCRYPTION_KEY");
  return pesepayRequest("/payments/initiate", {
    method: "POST",
    body: JSON.stringify({
      payload: await encrypt({
        amountDetails: { amount: input.amount, currencyCode: input.currencyCode },
        reasonForPayment: input.reasonForPayment,
        merchantReference: input.merchantReference,
        resultUrl: `${requireKey("SUPABASE_URL")}/functions/v1/pesepay`,
        returnUrl: input.returnUrl,
      }, encryptionKey),
    }),
  }, encryptionKey);
}

async function checkPayment(reference: string): Promise<Transaction> {
  const encryptionKey = requireKey("PESEPAY_ENCRYPTION_KEY");
  return pesepayRequest(
    `/payments/check-payment?referenceNumber=${encodeURIComponent(reference)}`,
    { method: "GET" },
    encryptionKey,
  );
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isFailedStatus(status: string | undefined): boolean {
  return ["FAILED", "CANCELLED", "CANCELED"].includes(status ?? "");
}

async function getMembership(
  admin: ReturnType<typeof adminClient>,
  workspaceId: string,
  userId: string,
) {
  const { data, error } = await admin
    .from("workspace_members")
    .select("user_id, role")
    .eq("workspace_id", workspaceId)
    .eq("user_id", userId)
    .eq("status", "active")
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function settleWalletDeposit(
  admin: ReturnType<typeof adminClient>,
  deposit: OrderTransaction,
  verified: Transaction,
): Promise<void> {
  const amount = verified.amountDetails?.amount;
  const currency = verified.amountDetails?.currencyCode;
  if (!deposit.pesepay_reference || typeof amount !== "number" || !currency) {
    throw new Error("Pesepay returned incomplete wallet deposit details");
  }
  const { error } = await admin.rpc("settle_workspace_pesepay_deposit", {
    p_reference: deposit.pesepay_reference,
    p_amount: amount,
    p_currency_code: currency,
  });
  if (error) throw error;
}

async function settlePackagePurchase(
  admin: ReturnType<typeof adminClient>,
  purchase: OrderTransaction,
  verified: Transaction,
): Promise<void> {
  const amount = verified.amountDetails?.amount;
  const currency = verified.amountDetails?.currencyCode;
  if (!purchase.pesepay_reference || typeof amount !== "number" || !currency) {
    throw new Error("Pesepay returned incomplete package purchase details");
  }
  const { error } = await admin.rpc("settle_workspace_package_purchase", {
    p_reference: purchase.pesepay_reference,
    p_amount: amount,
    p_currency_code: currency,
  });
  if (error) throw error;
}

function failedStatusFor(providerStatus: string | undefined): "failed" | "cancelled" {
  return providerStatus === "CANCELLED" || providerStatus === "CANCELED" ? "cancelled" : "failed";
}

async function findOrderByReference(
  admin: ReturnType<typeof adminClient>,
  reference: string,
): Promise<OrderTransaction | null> {
  const { data, error } = await admin
    .from("workspace_pesepay_transactions")
    .select(ORDER_SELECT)
    .eq("pesepay_reference", reference)
    .in("kind", ["deposit", "storage_purchase", "ai_credit_purchase", "invoice_payment"])
    .maybeSingle();
  if (error) throw error;
  return (data as OrderTransaction | null) ?? null;
}

async function findOrderById(
  admin: ReturnType<typeof adminClient>,
  orderId: string,
  workspaceId: string,
  callerId: string,
): Promise<OrderTransaction | null> {
  const { data, error } = await admin
    .from("workspace_pesepay_transactions")
    .select(ORDER_SELECT)
    .eq("id", orderId)
    .eq("workspace_id", workspaceId)
    .eq("user_id", callerId)
    .maybeSingle();
  if (error) throw error;
  return (data as OrderTransaction | null) ?? null;
}

/**
 * The one place an invoice is marked paid.
 *
 * Called by the provider callback, by the return-from-checkout verification and
 * by the reconciliation sweep, so all three agree on the amount check, the
 * payment row and the invoice status. A mismatch is returned, not thrown: it is
 * a fact the caller should report rather than a crash.
 */
async function settleInvoicePayment(
  admin: ReturnType<typeof adminClient>,
  invoice: {
    id: string;
    workspace_id: string;
    invoice_number: string;
    total: number;
    currency_code: string;
    status: string;
  },
  reference: string,
  verified: Transaction,
  providerStatus: string | null,
): Promise<{ mismatch?: string }> {
  const mismatch = invoicePaymentProblem(verified, invoice);
  if (mismatch) return { mismatch };
  const amount = verified.amountDetails?.amount as number;

  const { data: order, error: orderError } = await admin
    .from("workspace_pesepay_transactions")
    .select(ORDER_SELECT)
    .eq("pesepay_reference", reference)
    .eq("kind", "invoice_payment")
    .maybeSingle();
  if (orderError) throw orderError;
  if (order && (order as OrderTransaction).status !== "completed") {
    const { error } = await admin
      .from("workspace_pesepay_transactions")
      .update({
        status: "completed",
        related_id: invoice.id,
        provider_status: providerStatus,
        completed_at: new Date().toISOString(),
      })
      .eq("id", (order as OrderTransaction).id)
      .eq("status", "pending");
    if (error) throw error;
  }

  if (invoice.status === "paid") return {};

  const { data: existing, error: existingError } = await admin
    .from("payments")
    .select("id")
    .eq("reference", reference)
    .maybeSingle();
  if (existingError) throw existingError;
  if (!existing) {
    const { error: paymentError } = await admin.from("payments").insert({
      workspace_id: invoice.workspace_id,
      invoice_id: invoice.id,
      amount,
      paid_on: new Date().toISOString().slice(0, 10),
      payment_method: "Pesepay",
      reference,
      notes: `Invoice ${invoice.invoice_number} paid via Pesepay`,
    });
    if (paymentError) throw paymentError;
  }
  const { error: updateError } = await admin
    .from("invoices")
    .update({ status: "paid", paid_at: new Date().toISOString() })
    .eq("id", invoice.id);
  if (updateError) throw updateError;
  return {};
}

type InvoiceRow = {
  id: string;
  workspace_id: string;
  invoice_number: string;
  total: number;
  currency_code: string;
  status: string;
  pesepay_reference: string | null;
};

const INVOICE_SELECT =
  "id, workspace_id, invoice_number, total, currency_code, status, pesepay_reference";

async function invoiceByReference(
  admin: ReturnType<typeof adminClient>,
  reference: string,
): Promise<InvoiceRow | null> {
  const { data, error } = await admin
    .from("invoices")
    .select(INVOICE_SELECT)
    .eq("pesepay_reference", reference)
    .maybeSingle();
  if (error) throw error;
  return (data as InvoiceRow | null) ?? null;
}

/**
 * Ask the provider about an invoice that has a payment reference.
 *
 * The verdict is the provider's, never the browser's: the query string on the
 * return URL only says where to look. Its `reason` is our own sentence, safe to
 * show next to the invoice.
 */
async function invoiceVerdict(
  admin: ReturnType<typeof adminClient>,
  invoice: InvoiceRow,
): Promise<{
  status: "paid" | "pending" | "failed" | "unpaid";
  reason?: string;
  transactionStatus?: string | null;
}> {
  if (invoice.status === "paid") return { status: "paid" };
  const reference = invoice.pesepay_reference?.trim();
  if (!reference) return { status: "unpaid", reason: "no payment has been started for this invoice" };

  const verified = await checkPayment(reference);
  const providerStatus = verified.transactionStatus ?? null;

  if (verified.transactionStatus === "SUCCESS") {
    const settled = await settleInvoicePayment(admin, invoice, reference, verified, providerStatus);
    if (settled.mismatch) {
      return { status: "failed", reason: settled.mismatch, transactionStatus: providerStatus };
    }
    return { status: "paid", transactionStatus: providerStatus };
  }

  if (isFailedStatus(verified.transactionStatus)) {
    const { error } = await admin
      .from("workspace_pesepay_transactions")
      .update({ status: failedStatusFor(verified.transactionStatus), provider_status: providerStatus })
      .eq("pesepay_reference", reference)
      .eq("kind", "invoice_payment")
      .eq("status", "pending");
    if (error) throw error;
    return { status: "failed", transactionStatus: providerStatus };
  }

  const { error } = await admin
    .from("workspace_pesepay_transactions")
    .update({ provider_status: providerStatus })
    .eq("pesepay_reference", reference)
    .eq("kind", "invoice_payment");
  if (error) throw error;
  return { status: "pending", transactionStatus: providerStatus };
}

async function invoiceForWorkspace(
  admin: ReturnType<typeof adminClient>,
  invoiceId: string,
  workspaceId: string,
): Promise<InvoiceRow | null> {
  const { data, error } = await admin
    .from("invoices")
    .select(INVOICE_SELECT)
    .eq("id", invoiceId)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  return (data as InvoiceRow | null) ?? null;
}

/**
 * Confirm an invoice payment from the return-from-checkout page.
 *
 * The page only carries the invoice id, so the provider is asked about the
 * reference stored on the invoice -- a browser cannot assert its way to "paid".
 */
async function verifyInvoice(
  admin: ReturnType<typeof adminClient>,
  callerId: string,
  body: { workspaceId?: string; invoiceId?: string },
): Promise<Response> {
  if (!body.workspaceId || !body.invoiceId) {
    return json({ error: "workspaceId and invoiceId are required" }, 400);
  }
  const member = await getMembership(admin, body.workspaceId, callerId);
  if (!member) return json({ error: "not authorized for this workspace" }, 403);
  if (!["owner", "admin", "finance"].includes(member.role)) {
    return json({ error: "only workspace owners, admins, and finance managers can confirm invoices" }, 403);
  }

  const invoice = await invoiceForWorkspace(admin, body.invoiceId, body.workspaceId);
  if (!invoice) return json({ error: "invoice not found" }, 404);

  const verdict = await invoiceVerdict(admin, invoice);
  return json({
    status: verdict.status,
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoice_number,
    reason: verdict.reason ?? null,
    transactionStatus: verdict.transactionStatus ?? null,
  });
}

/**
 * The provider's result URL lands here.
 *
 * No header is required: the gateway's own answer (`checkPayment`) is the
 * authority, so a result-URL POST without an integration header still settles,
 * and a forged one settles nothing a real payment would not.
 */
async function settleCallback(
  admin: ReturnType<typeof adminClient>,
  callback: Transaction,
): Promise<Response> {
  const reference = callback.referenceNumber?.trim();
  if (!reference) return json({ error: "missing referenceNumber" }, 400);

  const verified = await checkPayment(reference);
  const providerStatus = verified.transactionStatus ?? callback.transactionStatus ?? null;
  const order = await findOrderByReference(admin, reference);

  if (verified.transactionStatus !== "SUCCESS") {
    if (order && isFailedStatus(verified.transactionStatus)) {
      const { error } = await admin
        .from("workspace_pesepay_transactions")
        .update({ status: failedStatusFor(verified.transactionStatus), provider_status: providerStatus })
        .eq("id", order.id)
        .eq("status", "pending");
      if (error) throw error;
    }
    return json({ accepted: true }, 200);
  }

  if (order && order.kind !== "invoice_payment") {
    if (order.status !== "completed") {
      if (order.kind === "deposit") {
        await settleWalletDeposit(admin, order, verified);
      } else {
        await settlePackagePurchase(admin, order, verified);
      }
    }
    const { error } = await admin
      .from("workspace_pesepay_transactions")
      .update({ provider_status: providerStatus })
      .eq("id", order.id);
    if (error) throw error;
    return json({ accepted: true }, 200);
  }

  const invoice = await invoiceByReference(admin, reference);
  if (!invoice) return json({ accepted: true }, 200);

  const settled = await settleInvoicePayment(admin, invoice, reference, verified, providerStatus);
  if (settled.mismatch) {
    console.error(`invoice ${invoice.invoice_number}: ${settled.mismatch}`);
    return json({ accepted: false, reason: settled.mismatch }, 200);
  }
  return json({ accepted: true }, 200);
}

/**
 * Settle whatever is still pending, for the payments nobody came back from.
 *
 * Run by the hourly cron: a buyer who closes the tab after paying should still
 * see the invoice paid, and a wallet deposit should still land.
 */
async function reconcilePending(
  admin: ReturnType<typeof adminClient>,
  limit = 25,
): Promise<Response> {
  const { data: orders, error } = await admin
    .from("workspace_pesepay_transactions")
    .select(ORDER_SELECT)
    .eq("status", "pending")
    .not("pesepay_reference", "is", null)
    .order("id", { ascending: true })
    .limit(limit);
  if (error) throw error;

  let completed = 0;
  let failed = 0;
  let pending = 0;
  const problems: string[] = [];

  for (const order of (orders ?? []) as OrderTransaction[]) {
    const reference = order.pesepay_reference?.trim();
    if (!reference) continue;
    try {
      const verified = await checkPayment(reference);
      const providerStatus = verified.transactionStatus ?? null;
      if (verified.transactionStatus === "SUCCESS") {
        if (order.kind === "invoice_payment") {
          const invoice = await invoiceByReference(admin, reference);
          if (!invoice) {
            problems.push(`${reference}: paid but no invoice carries that reference`);
            continue;
          }
          const settled = await settleInvoicePayment(admin, invoice, reference, verified, providerStatus);
          if (settled.mismatch) {
            problems.push(`${reference}: ${settled.mismatch}`);
            continue;
          }
        } else {
          await settleOrder(admin, order, verified);
          const { error: markError } = await admin
            .from("workspace_pesepay_transactions")
            .update({
              status: "completed",
              provider_status: providerStatus,
              completed_at: new Date().toISOString(),
            })
            .eq("id", order.id)
            .eq("status", "pending");
          if (markError) throw markError;
        }
        completed += 1;
        continue;
      }
      if (isFailedStatus(verified.transactionStatus)) {
        await markOrderFailed(admin, order, verified.transactionStatus);
        failed += 1;
        continue;
      }
      const { error: touchError } = await admin
        .from("workspace_pesepay_transactions")
        .update({ provider_status: providerStatus })
        .eq("id", order.id);
      if (touchError) throw touchError;
      pending += 1;
    } catch (cause) {
      problems.push(`${reference}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  return json({
    ok: true,
    checked: (orders ?? []).length,
    completed,
    failed,
    pending,
    problems,
  });
}

async function ensureWallet(
  admin: ReturnType<typeof adminClient>,
  workspaceId: string,
  callerId: string,
): Promise<string> {
  const { data, error } = await admin
    .from("workspace_pesepay_wallets")
    .upsert(
      { workspace_id: workspaceId, user_id: callerId, currency_code: "USD" },
      { onConflict: "workspace_id,user_id" },
    )
    .select("id")
    .single();
  if (error) throw error;
  return (data as { id: string }).id;
}

type OpenOrderInput = {
  workspaceId: string;
  callerId: string;
  kind: OrderKind;
  amount: number;
  currencyCode: string;
  description: string;
  reasonForPayment: string;
  returnUrl: string;
  packageSnapshot?: BillingPackage;
  onReferenceSaved?: (referenceNumber: string) => Promise<void>;
};

type OpenedOrder = {
  redirectUrl: string;
  referenceNumber: string;
  orderId: string;
};

async function openCheckoutOrder(
  req: Request,
  admin: ReturnType<typeof adminClient>,
  input: OpenOrderInput,
): Promise<OpenedOrder> {
  const walletId = await ensureWallet(admin, input.workspaceId, input.callerId);
  const snapshot = input.packageSnapshot;
  const { data: order, error } = await admin
    .from("workspace_pesepay_transactions")
    .insert({
      wallet_id: walletId,
      workspace_id: input.workspaceId,
      user_id: input.callerId,
      kind: input.kind,
      amount: input.amount,
      currency_code: input.currencyCode,
      description: input.description,
      package_id: snapshot?.id ?? null,
      credit_amount: snapshot?.credits ?? null,
      storage_mb: snapshot?.storage_mb ?? null,
      duration_days: snapshot?.duration_days ?? null,
      estimated_infrastructure_cost: snapshot?.estimated_infrastructure_cost ?? 0,
      estimated_payment_fee: snapshot?.estimated_payment_fee ?? 0,
    })
    .select("id")
    .single();
  if (error) throw error;
  const orderId = (order as { id: string }).id;

  try {
    const origin = allowedOrigin(req);
    const transaction = await createCheckout({
      amount: input.amount,
      currencyCode: input.currencyCode,
      reasonForPayment: input.reasonForPayment,
      merchantReference: orderId,
      returnUrl: input.returnUrl.replace("{orderId}", orderId),
    });
    if (!transaction.referenceNumber || !transaction.redirectUrl) {
      throw new Error("Pesepay returned an invalid checkout response");
    }
    const { error: updateError } = await admin
      .from("workspace_pesepay_transactions")
      .update({ pesepay_reference: transaction.referenceNumber })
      .eq("id", orderId);
    if (updateError) throw updateError;
    if (input.onReferenceSaved) await input.onReferenceSaved(transaction.referenceNumber);
    return {
      redirectUrl: transaction.redirectUrl,
      referenceNumber: transaction.referenceNumber,
      orderId,
    };
  } catch (error) {
    await admin
      .from("workspace_pesepay_transactions")
      .update({ status: "failed", provider_status: "NOT_INITIATED" })
      .eq("id", orderId);
    throw error;
  }
}

async function initiateWalletDeposit(
  req: Request,
  admin: ReturnType<typeof adminClient>,
  callerId: string,
  body: { workspaceId?: string; amount?: number },
): Promise<Response> {
  const amount = Number(body.amount);
  if (!body.workspaceId || !Number.isFinite(amount) || amount < 1 || amount > 10000) {
    return json({ error: "Enter a deposit amount between USD 1 and USD 10,000" }, 400);
  }
  if (Math.abs(amount * 100 - Math.round(amount * 100)) > 0.0001) {
    return json({ error: "Deposit amounts can have at most two decimal places" }, 400);
  }
  const member = await getMembership(admin, body.workspaceId, callerId);
  if (!member) return json({ error: "not authorized for this workspace" }, 403);

  const origin = allowedOrigin(req);
  const opened = await openCheckoutOrder(req, admin, {
    workspaceId: body.workspaceId,
    callerId,
    kind: "deposit",
    amount,
    currencyCode: "USD",
    description: "PesePay balance deposit",
    reasonForPayment: "SiteSurveyor prepaid balance deposit (non-refundable)",
    returnUrl: `${origin}/?view=billing&pesepay=wallet-return&deposit={orderId}`,
  });
  return json({ ...opened, depositId: opened.orderId });
}

async function settleOrder(
  admin: ReturnType<typeof adminClient>,
  order: OrderTransaction,
  verified: Transaction,
): Promise<void> {
  if (order.kind === "deposit") {
    await settleWalletDeposit(admin, order, verified);
    return;
  }
  await settlePackagePurchase(admin, order, verified);
}

async function markOrderFailed(
  admin: ReturnType<typeof adminClient>,
  order: OrderTransaction,
  providerStatus: string | undefined,
): Promise<void> {
  const { error } = await admin
    .from("workspace_pesepay_transactions")
    .update({ status: failedStatusFor(providerStatus), provider_status: providerStatus ?? null })
    .eq("id", order.id)
    .eq("status", "pending");
  if (error) throw error;
}

async function verifyOrder(
  admin: ReturnType<typeof adminClient>,
  callerId: string,
  body: { workspaceId?: string; depositId?: string; purchaseId?: string; orderId?: string },
): Promise<Response> {
  const orderId = body.orderId || body.purchaseId || body.depositId;
  if (!body.workspaceId || !orderId) {
    return json({ error: "workspaceId and orderId are required" }, 400);
  }
  const member = await getMembership(admin, body.workspaceId, callerId);
  if (!member) return json({ error: "not authorized for this workspace" }, 403);

  const order = await findOrderById(admin, orderId, body.workspaceId, callerId);
  if (!order) return json({ error: "payment not found" }, 404);
  if (order.kind === "invoice_payment") {
    // An invoice settles against its own terms, not the order's amount: the
    // reference on the invoice is what the provider is asked about.
    const invoice = order.pesepay_reference
      ? await invoiceByReference(admin, order.pesepay_reference)
      : null;
    if (!invoice) return json({ error: "invoice not found" }, 404);
    const verdict = await invoiceVerdict(admin, invoice);
    return json({
      status: verdict.status === "paid" ? "completed" : verdict.status,
      kind: "invoice_payment",
      invoiceId: invoice.id,
      reason: verdict.reason ?? null,
    });
  }
  if (order.status === "completed") return json({ status: "completed", kind: order.kind });
  if (order.status !== "pending" || !order.pesepay_reference) {
    return json({ status: order.status, kind: order.kind });
  }

  const verified = await checkPayment(order.pesepay_reference);
  if (verified.transactionStatus === "SUCCESS") {
    await settleOrder(admin, order, verified);
    return json({ status: "completed", kind: order.kind });
  }
  if (isFailedStatus(verified.transactionStatus)) {
    await markOrderFailed(admin, order, verified.transactionStatus);
    return json({ status: failedStatusFor(verified.transactionStatus), kind: order.kind });
  }
  const { error } = await admin
    .from("workspace_pesepay_transactions")
    .update({ provider_status: verified.transactionStatus ?? null })
    .eq("id", order.id);
  if (error) throw error;
  return json({ status: "pending", kind: order.kind, transactionStatus: verified.transactionStatus ?? null });
}

async function loadActivePackage(
  admin: ReturnType<typeof adminClient>,
  packageId: string,
  allowedKinds: BillingPackage["kind"][],
): Promise<BillingPackage | Response> {
  const { data, error } = await admin
    .from("billing_packages")
    .select(PACKAGE_SELECT)
    .eq("id", packageId)
    .eq("active", true)
    .maybeSingle();
  if (error) throw error;
  const pkg = data as BillingPackage | null;
  if (!pkg) return json({ error: "unknown or inactive package" }, 404);
  if (!allowedKinds.includes(pkg.kind)) {
    return json({ error: `${pkg.kind} packages cannot be purchased with this action` }, 400);
  }
  return pkg;
}

function isResponse(value: BillingPackage | Response): value is Response {
  return typeof (value as Response).status === "number";
}

async function initiatePackageCheckout(
  req: Request,
  admin: ReturnType<typeof adminClient>,
  callerId: string,
  body: { workspaceId?: string; packageId?: string },
): Promise<Response> {
  if (!body.workspaceId || !body.packageId) {
    return json({ error: "workspaceId and packageId are required" }, 400);
  }
  const member = await getMembership(admin, body.workspaceId, callerId);
  if (!member) return json({ error: "not authorized for this workspace" }, 403);
  if (!["owner", "admin", "finance"].includes(member.role)) {
    return json({ error: "only workspace owners, admins, and finance managers can purchase packages" }, 403);
  }

  const pkg = await loadActivePackage(admin, body.packageId, ["ai_credits", "storage"]);
  if (isResponse(pkg)) return pkg;
  const origin = allowedOrigin(req);
  const opened = await openCheckoutOrder(req, admin, {
    workspaceId: body.workspaceId,
    callerId,
    kind: pkg.kind === "ai_credits" ? "ai_credit_purchase" : "storage_purchase",
    amount: Number(pkg.amount),
    currencyCode: pkg.currency_code,
    description: `${pkg.label} (PesePay checkout)`,
    reasonForPayment: `SiteSurveyor ${pkg.label} (non-refundable)`,
    returnUrl: `${origin}/?view=billing&pesepay=package-return&purchase={orderId}`,
    packageSnapshot: pkg,
  });
  return json({ ...opened, purchaseId: opened.orderId, packageKind: pkg.kind });
}

async function initiateInvoiceCheckout(
  req: Request,
  admin: ReturnType<typeof adminClient>,
  callerId: string,
  body: { workspaceId?: string; invoiceId?: string },
): Promise<Response> {
  if (!body.workspaceId || !body.invoiceId) {
    return json({ error: "workspaceId and invoiceId are required" }, 400);
  }
  const member = await getMembership(admin, body.workspaceId, callerId);
  if (!member) return json({ error: "not authorized for this workspace" }, 403);
  if (!["owner", "admin", "finance"].includes(member.role)) {
    return json({ error: "only workspace owners, admins, and finance managers can pay invoices" }, 403);
  }

  const { data: invoice, error } = await admin
    .from("invoices")
    .select("id, workspace_id, invoice_number, total, currency_code, status")
    .eq("id", body.invoiceId)
    .eq("workspace_id", body.workspaceId)
    .maybeSingle();
  if (error) throw error;
  if (!invoice) return json({ error: "invoice not found" }, 404);
  if (invoice.status === "paid") return json({ error: "invoice is already paid" }, 409);
  if (!Number.isFinite(Number(invoice.total)) || Number(invoice.total) <= 0) {
    return json({ error: "invoice has an invalid total" }, 400);
  }
  if (invoice.currency_code !== "USD" && invoice.currency_code !== "ZWL") {
    return json({ error: "Pesepay supports USD and ZWL invoices only" }, 400);
  }

  const origin = allowedOrigin(req);
  const opened = await openCheckoutOrder(req, admin, {
    workspaceId: body.workspaceId,
    callerId,
    kind: "invoice_payment",
    amount: Number(invoice.total),
    currencyCode: invoice.currency_code,
    description: `Invoice ${invoice.invoice_number}`,
    reasonForPayment: `Invoice ${invoice.invoice_number}`,
    returnUrl: `${origin}/?view=billing&pesepay=return&invoice=${invoice.id}`,
    onReferenceSaved: async (referenceNumber) => {
      const { error: linkError } = await admin
        .from("invoices")
        .update({ pesepay_reference: referenceNumber })
        .eq("id", invoice.id);
      if (linkError) throw linkError;
    },
  });
  return json({ ...opened, invoiceId: invoice.id });
}

async function payPackageWithBalance(
  admin: ReturnType<typeof adminClient>,
  callerId: string,
  body: { workspaceId?: string; packageId?: string; storagePlanId?: string; requestId?: string },
  allowedKinds: BillingPackage["kind"][],
): Promise<Response> {
  const packageId = body.packageId || body.storagePlanId;
  if (!body.workspaceId || !packageId || !body.requestId || !isUuid(body.requestId)) {
    return json({ error: "workspaceId, packageId, and a valid requestId are required" }, 400);
  }
  const member = await getMembership(admin, body.workspaceId, callerId);
  if (!member) return json({ error: "not authorized for this workspace" }, 403);
  if (!["owner", "admin", "finance"].includes(member.role)) {
    return json({ error: "only workspace owners, admins, and finance managers can purchase packages" }, 403);
  }
  const pkg = await loadActivePackage(admin, packageId, allowedKinds);
  if (isResponse(pkg)) return pkg;

  const { data, error } = await admin
    .rpc("pay_workspace_package_with_balance", {
      p_workspace_id: body.workspaceId,
      p_user_id: callerId,
      p_package_id: packageId,
      p_request_id: body.requestId,
    })
    .single();
  if (error) throw error;
  const result = data as { purchase_id: string; remaining_balance: number | string };
  return json({
    status: "paid",
    purchaseId: result.purchase_id,
    balance: Number(result.remaining_balance),
  });
}

async function payInvoiceWithBalance(
  admin: ReturnType<typeof adminClient>,
  callerId: string,
  body: { workspaceId?: string; invoiceId?: string; requestId?: string },
): Promise<Response> {
  if (!body.workspaceId || !body.invoiceId || !body.requestId || !isUuid(body.requestId)) {
    return json({ error: "workspaceId, invoiceId, and a valid requestId are required" }, 400);
  }
  const member = await getMembership(admin, body.workspaceId, callerId);
  if (!member) return json({ error: "not authorized for this workspace" }, 403);
  if (!["owner", "admin", "finance"].includes(member.role)) {
    return json({ error: "only workspace owners, admins, and finance managers can pay invoices from the balance" }, 403);
  }

  const { data, error } = await admin
    .rpc("pay_workspace_invoice_with_balance", {
      p_workspace_id: body.workspaceId,
      p_user_id: callerId,
      p_invoice_id: body.invoiceId,
      p_request_id: body.requestId,
    })
    .single();
  if (error) throw error;
  const result = data as { payment_id: string; remaining_balance: number | string };
  return json({
    status: "paid",
    paymentId: result.payment_id,
    balance: Number(result.remaining_balance),
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const admin = adminClient();
  try {
    if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

    let body: {
      action?: string;
      invoiceId?: string;
      workspaceId?: string;
      packageId?: string;
      storagePlanId?: string;
      depositId?: string;
      purchaseId?: string;
      orderId?: string;
      requestId?: string;
      amount?: number;
      referenceNumber?: string;
      transactionStatus?: string;
    };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return json({ error: "invalid JSON body" }, 400);
    }

    // The provider's result URL. It carries only a reference; whether money
    // moved is decided by asking the provider (settleCallback), so the
    // integration header is optional rather than required -- the gateway's
    // result POST does not send one.
    const integrationKey = Deno.env.get("PESEPAY_INTEGRATION_KEY");
    const isIntegration = Boolean(integrationKey) && req.headers.get("authorization") === integrationKey;
    if (isIntegration || typeof body.referenceNumber === "string") {
      return await settleCallback(admin, body as { referenceNumber?: string; transactionStatus?: string });
    }

    const caller = await getCaller(req);

    if (body.action === "reconcile") {
      // Cron (service role) or a platform admin reviewing the books. Never a
      // workspace member: this sweeps every workspace's pending payments.
      const serviceKey =
        Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY");
      const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      const isService = Boolean(serviceKey) && token === serviceKey;
      if (!isService) {
        if (!caller) return json({ error: "service role or platform admin required" }, 401);
        const { data } = await admin
          .from("profiles")
          .select("is_platform_admin")
          .eq("id", caller.id)
          .maybeSingle();
        if (data?.is_platform_admin !== true) {
          return json({ error: "service role or platform admin required" }, 401);
        }
      }
      return await reconcilePending(admin);
    }

    if (!caller) return json({ error: "authentication required" }, 401);
    if (!body.workspaceId) return json({ error: "workspaceId is required" }, 400);

    if (body.action === "deposit") {
      return await initiateWalletDeposit(req, admin, caller.id, body);
    }
    if (body.action === "checkout-package") {
      return await initiatePackageCheckout(req, admin, caller.id, body);
    }
    if (body.action === "verify-deposit" || body.action === "verify-order") {
      return await verifyOrder(admin, caller.id, body);
    }
    if (body.action === "verify-invoice") {
      return await verifyInvoice(admin, caller.id, body);
    }
    if (body.action === "pay-package-balance") {
      return await payPackageWithBalance(admin, caller.id, body, ["ai_credits", "storage"]);
    }
    if (body.action === "pay-storage-balance") {
      return await payPackageWithBalance(admin, caller.id, body, ["storage"]);
    }
    if (body.action === "pay-invoice-balance") {
      return await payInvoiceWithBalance(admin, caller.id, body);
    }
    if (body.action === "pay-invoice") {
      return await initiateInvoiceCheckout(req, admin, caller.id, body);
    }
    return json({ error: "unknown action" }, 400);
  } catch (error) {
    // Log the detail server-side; the client only gets a generic message so
    // internal error text (provider payloads, SQL hints) is not disclosed.
    console.error("pesepay error", error);
    const detail = error instanceof Error ? error.message : "";
    // Provider credential/config problems are not a failed payment — say so
    // explicitly so users don't retry a deposit that can never succeed.
    if (/integration key|not configured|unauthorized|forbidden|invalid key/i.test(detail)) {
      return json(
        { error: "Payments are temporarily unavailable: our payment provider rejected the request. Please contact support." },
        502,
      );
    }
    return json({ error: "Pesepay payment failed. Please try again." }, 500);
  }
});
