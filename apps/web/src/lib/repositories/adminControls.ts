/**
 * Platform-admin control layer: user moderation, workspace member management,
 * credit adjustments, money/marketplace/EO/transport oversight, broadcast
 * messages, platform settings and ops counters.
 *
 * Everything here relies on the admin RLS policies and SECURITY DEFINER RPCs
 * from the `admin_controls` migration — a non-admin caller gets a policy or
 * function error, never data.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "../supabase/client.ts";

// Cast to generic SupabaseClient so we can query tables not in the generated schema
const adminDb = supabase as unknown as SupabaseClient;

// ── Types ──────────────────────────────────────────────────────────────────

export interface AdminProfileStatusRow {
  id: string;
  email: string | null;
  full_name: string | null;
  status: "active" | "suspended" | null;
  is_platform_admin: boolean;
  suspended_at: string | null;
  suspension_reason: string | null;
}

export type AdminUserAction = "suspend" | "unsuspend" | "delete" | "reset_password";

export interface CreditAccountRow {
  workspace_id: string;
  balance: number;
  updated_at: string;
  workspace_name?: string | null;
}

export interface CreditTransactionRow {
  id: string;
  workspace_id: string;
  actor_user_id: string | null;
  kind: string;
  credits_delta: number;
  balance_after: number;
  operation_id: string;
  description: string;
  related_id: string | null;
  created_at: string;
}

export interface PesepayTransactionAdminRow {
  id: string;
  workspace_id: string;
  user_id: string;
  kind: string;
  amount: number;
  currency_code: string;
  status: string;
  description: string;
  pesepay_reference: string | null;
  credit_amount: number | null;
  storage_mb: number | null;
  provider_status: string | null;
  refunded_at: string | null;
  refund_reason: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface PaymentAdminRow {
  id: string;
  workspace_id: string;
  invoice_id: string;
  paid_on: string;
  amount: number;
  payment_method: string | null;
  reference: string | null;
  notes: string | null;
  created_at: string;
}

export interface InvoiceAdminRow {
  id: string;
  workspace_id: string;
  invoice_number: string;
  issue_date: string;
  due_date: string | null;
  status: string;
  currency_code: string;
  total: number;
  paid_at: string | null;
  created_at: string;
}

export interface MarketReviewAdminRow {
  id: string;
  kind: string;
  item_id: string;
  author_user_id: string;
  rating: number;
  body: string | null;
  is_hidden: boolean;
  created_at: string;
}

export interface ListingReviewAdminRow {
  id: string;
  order_id: string;
  listing_id: string;
  reviewer_workspace_id: string;
  rating: number;
  title: string;
  body: string;
  is_hidden: boolean;
  created_at: string;
}

export interface OrderAdminRow {
  id: string;
  buyer_workspace_id: string;
  listing_workspace_id: string;
  listing_id: string;
  amount: number;
  currency: string;
  platform_fee_amount: number;
  provider: string;
  payment_status: string;
  created_at: string;
}

export interface InquiryAdminRow {
  id: string;
  kind: string;
  item_id: string;
  requester_user_id: string;
  requester_name: string | null;
  requester_email: string | null;
  message: string | null;
  status: string;
  created_at: string;
}

export interface SurveyRunAdminRow {
  id: string;
  workspace_id: string;
  created_by: string | null;
  status: string;
  stage: string | null;
  progress: number;
  latitude: number;
  longitude: number;
  client_name: string;
  quoted_credits: number | null;
  error_message: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface TransportBookingAdminRow {
  id: string;
  tracking_code: string;
  workspace_id: string;
  mode: string;
  contents: string;
  recipient_name: string;
  fee: number;
  currency: string;
  status: string;
  fee_status: string;
  cancel_reason: string | null;
  created_at: string;
}

export interface PlatformSettingRow {
  key: string;
  value: Record<string, unknown>;
  description: string | null;
  updated_at: string;
}

export interface TableCountRow {
  table_name: string;
  row_count: number;
}

export interface WorkspaceMemberAdminRow {
  id: string;
  workspace_id: string;
  user_id: string;
  role: string;
  status: string;
  joined_at: string | null;
  profile?: { email: string | null; full_name: string | null } | null;
}

// ── User moderation ────────────────────────────────────────────────────────

/** Auth-level actions (ban / delete / recovery link) need the service role,
 *  so they go through the admin-user-actions edge function. */
export async function adminUserAction(
  action: AdminUserAction,
  userId: string,
  reason?: string,
): Promise<{ recovery_link?: string }> {
  const { data, error } = await supabase.functions.invoke("admin-user-actions", {
    body: { action, userId, reason: reason ?? null },
  });
  if (error) {
    const message = (data as { error?: string } | null)?.error ?? error.message;
    throw new Error(message);
  }
  return (data as { recovery_link?: string }) ?? {};
}

// ── Workspaces ─────────────────────────────────────────────────────────────

export async function adminDeleteWorkspace(workspaceId: string): Promise<void> {
  const { error } = await adminDb.rpc("admin_delete_workspace", { p_workspace_id: workspaceId });
  if (error) throw error;
}

export async function adminSetMemberRole(memberId: string, role: string): Promise<void> {
  const { error } = await adminDb.rpc("admin_set_workspace_member_role", {
    p_member_id: memberId,
    p_role: role,
  });
  if (error) throw error;
}

export async function adminRemoveMember(memberId: string): Promise<void> {
  const { error } = await adminDb.rpc("admin_remove_workspace_member", { p_member_id: memberId });
  if (error) throw error;
}

// ── Credits ────────────────────────────────────────────────────────────────

export async function listCreditAccounts(): Promise<CreditAccountRow[]> {
  const { data, error } = await adminDb
    .from("workspace_ai_credit_accounts")
    .select("workspace_id, balance, updated_at")
    .order("balance", { ascending: false });
  if (error) throw error;
  const accounts = (data ?? []).map((row) => ({
    workspace_id: row.workspace_id,
    balance: Number(row.balance),
    updated_at: row.updated_at,
    workspace_name: null as string | null,
  }));
  const ids = accounts.map((a) => a.workspace_id);
  if (ids.length > 0) {
    const { data: ws, error: wsErr } = await adminDb
      .from("workspaces")
      .select("id, name")
      .in("id", ids);
    if (wsErr) throw wsErr;
    const names = new Map((ws ?? []).map((w) => [w.id, w.name]));
    for (const account of accounts) account.workspace_name = names.get(account.workspace_id) ?? null;
  }
  return accounts;
}

export async function listCreditTransactions(
  workspaceId: string | null,
  limit = 200,
): Promise<CreditTransactionRow[]> {
  let query = adminDb
    .from("workspace_ai_credit_transactions")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (workspaceId) query = query.eq("workspace_id", workspaceId);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).map((row) => ({
    ...row,
    credits_delta: Number(row.credits_delta),
    balance_after: Number(row.balance_after),
  })) as CreditTransactionRow[];
}

export async function adminAdjustCredits(
  workspaceId: string,
  delta: number,
  reason: string,
): Promise<{ transaction_id: string; remaining_balance: number }> {
  const { data, error } = await adminDb.rpc("admin_adjust_workspace_credits", {
    p_workspace_id: workspaceId,
    p_delta: delta,
    p_reason: reason,
  });
  if (error) throw error;
  const row = (data as { transaction_id: string; remaining_balance: number }[] | null)?.[0];
  if (!row) throw new Error("Credit adjustment returned no result");
  return { transaction_id: row.transaction_id, remaining_balance: Number(row.remaining_balance) };
}

// ── Money ──────────────────────────────────────────────────────────────────

export async function listPesepayTransactionsAdmin(limit = 200): Promise<PesepayTransactionAdminRow[]> {
  const { data, error } = await adminDb
    .from("workspace_pesepay_transactions")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as PesepayTransactionAdminRow[];
}

/** Record a settled provider refund (also claws back granted credits). */
export async function recordPesepayRefund(
  transactionId: string,
  reason: string,
): Promise<{ credits_reclaimed: number; storage_mb_revoked: number }> {
  const { data, error } = await adminDb.rpc("record_pesepay_transaction_refund", {
    p_transaction_id: transactionId,
    p_reason: reason,
  });
  if (error) throw error;
  const row = (data as { credits_reclaimed: number; storage_mb_revoked: number }[] | null)?.[0];
  return {
    credits_reclaimed: Number(row?.credits_reclaimed ?? 0),
    storage_mb_revoked: Number(row?.storage_mb_revoked ?? 0),
  };
}

export async function listPaymentsAdmin(limit = 200): Promise<PaymentAdminRow[]> {
  const { data, error } = await adminDb
    .from("payments")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as PaymentAdminRow[];
}

export async function listInvoicesAdmin(limit = 200): Promise<InvoiceAdminRow[]> {
  const { data, error } = await adminDb
    .from("invoices")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as InvoiceAdminRow[];
}

// ── Marketplace moderation ─────────────────────────────────────────────────

export async function listMarketReviewsAdmin(): Promise<MarketReviewAdminRow[]> {
  const { data, error } = await adminDb
    .from("market_reviews")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(300);
  if (error) throw error;
  return (data ?? []) as MarketReviewAdminRow[];
}

export async function listListingReviewsAdmin(): Promise<ListingReviewAdminRow[]> {
  const { data, error } = await adminDb
    .from("marketplace_listing_reviews")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(300);
  if (error) throw error;
  return (data ?? []) as ListingReviewAdminRow[];
}

export async function adminSetReviewHidden(
  table: "market_reviews" | "marketplace_listing_reviews",
  reviewId: string,
  hidden: boolean,
): Promise<void> {
  const { error } = await adminDb
    .from(table)
    .update({ is_hidden: hidden })
    .eq("id", reviewId);
  if (error) throw error;
}

export async function listOrdersAdmin(): Promise<OrderAdminRow[]> {
  const { data, error } = await adminDb
    .from("marketplace_orders")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(300);
  if (error) throw error;
  return (data ?? []) as OrderAdminRow[];
}

export async function adminSetOrderStatus(orderId: string, status: string): Promise<void> {
  const { error } = await adminDb.rpc("admin_set_order_payment_status", {
    p_order_id: orderId,
    p_status: status,
  });
  if (error) throw error;
}

export async function listInquiriesAdmin(): Promise<InquiryAdminRow[]> {
  const { data, error } = await adminDb
    .from("market_inquiries")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(300);
  if (error) throw error;
  return (data ?? []) as InquiryAdminRow[];
}

export async function adminSetInquiryStatus(inquiryId: string, status: string): Promise<void> {
  const { error } = await adminDb.rpc("admin_set_inquiry_status", {
    p_inquiry_id: inquiryId,
    p_status: status,
  });
  if (error) throw error;
}

// ── EO surveys ─────────────────────────────────────────────────────────────

export async function listSurveyRunsAdmin(limit = 200): Promise<SurveyRunAdminRow[]> {
  const { data, error } = await adminDb
    .from("survey_runs")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as SurveyRunAdminRow[];
}

export async function adminCancelSurveyRun(
  runId: string,
  reason: string,
): Promise<{ credits_reversed: number }> {
  const { data, error } = await adminDb.rpc("admin_cancel_survey_run", {
    p_run_id: runId,
    p_reason: reason,
  });
  if (error) throw error;
  const row = (data as { credits_reversed: number }[] | null)?.[0];
  return { credits_reversed: Number(row?.credits_reversed ?? 0) };
}

// ── Transport bookings ─────────────────────────────────────────────────────

export async function listTransportBookingsAdmin(limit = 200): Promise<TransportBookingAdminRow[]> {
  const { data, error } = await adminDb
    .from("transport_bookings")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as TransportBookingAdminRow[];
}

export async function adminCancelTransportBooking(bookingId: string, reason: string | null): Promise<void> {
  const { error } = await adminDb.rpc("admin_cancel_transport_booking", {
    p_booking_id: bookingId,
    p_reason: reason,
  });
  if (error) throw error;
}

// ── Broadcast & platform settings ──────────────────────────────────────────

export async function adminBroadcastNotification(
  title: string,
  body: string,
  link?: string,
): Promise<number> {
  const { data, error } = await adminDb.rpc("admin_broadcast_notification", {
    p_title: title,
    p_body: body,
    p_link: link ?? null,
  });
  if (error) throw error;
  return (data as { notification_id: string; user_id: string }[] | null)?.length ?? 0;
}

export async function listPlatformSettings(): Promise<PlatformSettingRow[]> {
  const { data, error } = await adminDb
    .from("platform_settings")
    .select("*")
    .order("key");
  if (error) throw error;
  return (data ?? []) as PlatformSettingRow[];
}

export async function adminSetPlatformSetting(
  key: string,
  value: Record<string, unknown>,
  description?: string,
): Promise<void> {
  const { error } = await adminDb.rpc("admin_set_platform_setting", {
    p_key: key,
    p_value: value,
    p_description: description ?? null,
  });
  if (error) throw error;
}

/** Public read (RLS allows anon) — used by the app shell for banner/flags. */
export async function getPlatformSetting(key: string): Promise<Record<string, unknown> | null> {
  const { data, error } = await adminDb
    .from("platform_settings")
    .select("value")
    .eq("key", key)
    .maybeSingle();
  if (error) throw error;
  const row = data as { value: Record<string, unknown> } | null;
  return row?.value ?? null;
}

// ── Ops ────────────────────────────────────────────────────────────────────

export async function adminPlatformTableCounts(): Promise<TableCountRow[]> {
  const { data, error } = await adminDb.rpc("admin_platform_table_counts");
  if (error) throw error;
  return ((data ?? []) as TableCountRow[]).map((row) => ({
    table_name: row.table_name,
    row_count: Number(row.row_count),
  }));
}
