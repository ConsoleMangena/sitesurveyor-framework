import { getCurrentUser } from "../auth/session.ts";
import { supabase } from "../supabase/client.ts";
import type { Tables, TablesInsert, TablesUpdate } from "../supabase/types.ts";

export type InvoiceRow = Tables<"invoices">;
export type InvoiceInsert = TablesInsert<"invoices">;
export type InvoiceUpdate = TablesUpdate<"invoices">;
export type InvoiceItemRow = Tables<"invoice_items">;
export type InvoiceItemInsert = TablesInsert<"invoice_items">;

export interface InvoiceWithDetails extends InvoiceRow {
  organization_name: string | null;
  project_name: string | null;
  [key: string]: unknown;
}

export async function listInvoices(
  workspaceId: string,
): Promise<InvoiceWithDetails[]> {
  const user = await getCurrentUser();
  if (!user) return [];

  const { data, error } = await supabase
    .from("invoices")
    .select("*, organizations(name), projects(name)")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false });

  if (error) throw error;

  return (data ?? []).map((row) => {
    const org = row.organizations as { name: string } | null;
    const proj = row.projects as { name: string } | null;
    return {
      ...row,
      organizations: row.organizations,
      projects: row.projects,
      organization_name: org?.name ?? null,
      project_name: proj?.name ?? null,
    } as InvoiceWithDetails;
  });
}

export async function getInvoiceWithItems(
  invoiceId: string,
): Promise<{ invoice: InvoiceRow; items: InvoiceItemRow[] } | null> {
  const { data: invoice, error: invoiceError } = await supabase
    .from("invoices")
    .select("*")
    .eq("id", invoiceId)
    .maybeSingle();

  if (invoiceError) throw invoiceError;
  if (!invoice) return null;

  const { data: items, error: itemsError } = await supabase
    .from("invoice_items")
    .select("*")
    .eq("invoice_id", invoiceId)
    .order("line_number");

  if (itemsError) throw itemsError;

  return { invoice, items: items ?? [] };
}

export async function createInvoice(
  workspaceId: string,
  input: Omit<InvoiceInsert, "workspace_id" | "created_by">,
  items: Omit<InvoiceItemInsert, "workspace_id" | "invoice_id">[],
): Promise<InvoiceRow> {
  const user = await getCurrentUser();
  if (!user) throw new Error("You must be signed in to create an invoice.");

  const { data, error } = await supabase.rpc("create_invoice_with_items", {
    p_workspace_id: workspaceId,
    p_invoice: input,
    p_items: items,
  });
  if (error) throw error;

  const result = data as { invoice: InvoiceRow } | null;
  if (!result?.invoice) throw new Error("Invoice creation returned no invoice.");
  return result.invoice;
}

export async function updateInvoice(
  id: string,
  patch: InvoiceUpdate,
): Promise<InvoiceRow> {
  const user = await getCurrentUser();
  if (!user) throw new Error("You must be signed in to update an invoice.");

  const { data, error } = await supabase
    .from("invoices")
    .update(patch)
    .eq("id", id)
    .select("*")
    .single();

  if (error) throw error;
  return data;
}

export async function deleteInvoice(id: string): Promise<void> {
  const user = await getCurrentUser();
  if (!user) throw new Error("You must be signed in to delete an invoice.");

  const { error } = await supabase.from("invoices").delete().eq("id", id);
  if (error) throw error;
}

/** Marks a draft invoice sent, recording when it went out. */
export async function markInvoiceSent(id: string): Promise<InvoiceRow> {
  return updateInvoice(id, {
    status: "sent",
    sent_at: new Date().toISOString(),
  });
}

/** Marks an open invoice paid. */
export async function markInvoicePaid(id: string): Promise<InvoiceRow> {
  return updateInvoice(id, {
    status: "paid",
    paid_at: new Date().toISOString(),
  });
}

/**
 * Records a payment reminder (atomic increment + timestamp on the server,
 * finance-gated) and marks the invoice overdue when the due date has passed.
 */
export async function recordInvoiceReminder(id: string): Promise<InvoiceRow> {
  const { data, error } = await supabase.rpc("record_invoice_reminder", {
    p_invoice_id: id,
  });
  if (error) throw error;
  return data as InvoiceRow;
}

export async function saveInvoiceItems(
  workspaceId: string,
  invoiceId: string,
  items: Omit<InvoiceItemInsert, "workspace_id" | "invoice_id">[],
): Promise<InvoiceItemRow[]> {
  const user = await getCurrentUser();
  if (!user) throw new Error("You must be signed in to update invoice items.");

  const { data, error } = await supabase.rpc("replace_invoice_items", {
    p_workspace_id: workspaceId,
    p_invoice_id: invoiceId,
    p_items: items,
  });
  if (error) throw error;

  const result = data as { items: InvoiceItemRow[] } | null;
  if (!result || !Array.isArray(result.items)) {
    throw new Error("Invoice item replacement returned no items.");
  }
  return result.items;
}
