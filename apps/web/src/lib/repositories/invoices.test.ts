import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInvoice, saveInvoiceItems } from "./invoices.ts";
import { supabase } from "../supabase/client.ts";
import type { InvoiceItemRow, InvoiceRow } from "./invoices.ts";

vi.mock("../supabase/client.ts", () => ({
  supabase: { from: vi.fn(), rpc: vi.fn() },
}));
vi.mock("../auth/session.ts", () => ({
  getCurrentUser: vi.fn(async () => ({ id: "creator-id" })),
}));

const workspaceId = "11111111-1111-4111-8111-111111111111";
const rpcMock = vi.mocked((supabase as unknown as {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{
    data: unknown;
    error: { message: string; code: string } | null;
  }>;
}).rpc);
const invoice = { id: "invoice-id", workspace_id: workspaceId } as InvoiceRow;
const item = {
  id: "item-id",
  invoice_id: invoice.id,
  workspace_id: workspaceId,
  line_number: 1,
} as InvoiceItemRow;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("transactional invoice writes", () => {
  it("creates the invoice and items with one RPC and returns its invoice", async () => {
    const input = { invoice_number: "INV-1" };
    const items = [{ description: "Survey", qty: 1, rate: 100 }];
    rpcMock.mockResolvedValue({ data: { invoice, items: [item] }, error: null });

    await expect(createInvoice(workspaceId, input, items)).resolves.toBe(invoice);

    expect(supabase.from).not.toHaveBeenCalled();
    expect(rpcMock).toHaveBeenCalledOnce();
    expect(rpcMock).toHaveBeenCalledWith("create_invoice_with_items", {
      p_workspace_id: workspaceId,
      p_invoice: input,
      p_items: items,
    });
  });

  it("propagates item insertion failures instead of reporting a created invoice", async () => {
    const error = { message: "invalid item rate", code: "22023" };
    rpcMock.mockResolvedValue({ data: null, error });

    await expect(createInvoice(workspaceId, { invoice_number: "INV-2" }, [
      { description: "Bad item", qty: 1, rate: -1 },
    ])).rejects.toBe(error);
  });

  it("replaces items, including an empty list, with one RPC", async () => {
    rpcMock.mockResolvedValue({ data: { items: [] }, error: null });

    await expect(saveInvoiceItems(workspaceId, invoice.id, [])).resolves.toEqual([]);

    expect(supabase.from).not.toHaveBeenCalled();
    expect(rpcMock).toHaveBeenCalledWith("replace_invoice_items", {
      p_workspace_id: workspaceId,
      p_invoice_id: invoice.id,
      p_items: [],
    });
  });

  it("propagates replacement failures so old items are not assumed to be gone", async () => {
    const error = { message: "invoice belongs to another workspace", code: "42501" };
    rpcMock.mockResolvedValue({ data: null, error });

    await expect(saveInvoiceItems(workspaceId, invoice.id, [
      { description: "Replacement", qty: 1, rate: 10 },
    ])).rejects.toBe(error);
  });
});
