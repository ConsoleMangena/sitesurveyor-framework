import { describe, expect, it } from "vitest";
import type { BusinessProfile } from "./businessProfile.ts";
import {
  calculateDocumentTotal,
  formatDocCurrency,
  generateDocumentHtml,
  type PrintableDocument,
} from "./printDocument.ts";

function profile(overrides: Partial<BusinessProfile> = {}): BusinessProfile {
  return {
    name: "Acme Surveying",
    address: "1 Main St",
    taxNumber: "TAX-1",
    phone: "+123",
    email: "billing@acme.test",
    website: "acme.test",
    currency: "USD",
    vatRate: 15,
    paperSize: "A4",
    bankName: "",
    bankAccountName: "",
    bankAccountNumber: "",
    bankBranch: "",
    ...overrides,
  };
}

function doc(overrides: Partial<PrintableDocument> = {}): PrintableDocument {
  return {
    type: "invoice",
    id: "INV-001",
    status: "Paid",
    client: "Kopje Farm",
    project: "Survey 1",
    date: "2026-11-01",
    dueDate: "2026-11-15",
    items: [{ description: "Drone survey", qty: 2, unit: "ha", rate: 100 }],
    business: profile(),
    ...overrides,
  };
}

describe("calculateDocumentTotal", () => {
  const items = [{ description: "Work", qty: 2, unit: "ha", rate: 100 }];

  it("applies the default 15% VAT", () => {
    const t = calculateDocumentTotal(items);
    expect(t).toEqual({ subtotal: 200, discount: 0, vatRate: 15, vat: 30, total: 230 });
  });

  it("honours a custom VAT rate, including 0% (exempt)", () => {
    expect(calculateDocumentTotal(items, { vatRate: 20 }).vat).toBe(40);
    const exempt = calculateDocumentTotal(items, { vatRate: 0 });
    expect(exempt.vat).toBe(0);
    expect(exempt.total).toBe(200);
  });

  it("clamps an out-of-range VAT rate", () => {
    expect(calculateDocumentTotal(items, { vatRate: 250 }).vatRate).toBe(100);
    expect(calculateDocumentTotal(items, { vatRate: -5 }).vatRate).toBe(0);
  });

  it("applies a percentage discount before VAT", () => {
    const t = calculateDocumentTotal(items, { discountPercent: 10 });
    expect(t.discount).toBe(20);
    expect(t.vat).toBe(27); // 15% of 180
    expect(t.total).toBe(207);
  });

  it("applies a fixed discount before VAT", () => {
    const t = calculateDocumentTotal(items, { discountFixed: 50, vatRate: 15 });
    expect(t.discount).toBe(50);
    expect(t.vat).toBe(22.5);
    expect(t.total).toBe(172.5);
  });

  it("never discounts below zero", () => {
    const t = calculateDocumentTotal(items, { discountPercent: 100, discountFixed: 500 });
    expect(t.discount).toBe(200);
    expect(t.vat).toBe(0);
    expect(t.total).toBe(0);
  });

  it("rounds to cents", () => {
    const t = calculateDocumentTotal([{ description: "x", qty: 3, unit: null, rate: 33.333 }]);
    expect(t.subtotal).toBe(100);
    expect(t.vat).toBe(15);
    expect(t.total).toBe(115);
  });
});

describe("formatDocCurrency", () => {
  it("formats USD and other ISO codes", () => {
    expect(formatDocCurrency(1234.5, "USD")).toBe("$1,234.50");
    expect(formatDocCurrency(1234.5, "EUR")).toContain("1,234.50");
  });

  it("falls back to USD for a malformed code", () => {
    expect(formatDocCurrency(10, "not-a-code")).toBe("$10.00");
  });
});

describe("generateDocumentHtml", () => {
  it("escapes HTML in user-supplied fields", () => {
    const html = generateDocumentHtml(doc({ client: "<script>alert(1)</script>" }));
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("prints the configured VAT rate in the totals", () => {
    expect(generateDocumentHtml(doc())).toContain("VAT (15%)");
    const exempt = generateDocumentHtml(doc({ business: profile({ vatRate: 0 }) }));
    expect(exempt).toContain("VAT (0%)");
    expect(exempt).not.toContain("VAT (15%)");
  });

  it("prints money in the configured currency", () => {
    const html = generateDocumentHtml(doc({ business: profile({ currency: "EUR" }) }));
    expect(html).toContain("€");
    expect(html).not.toContain("$230.00");
  });

  it("adds a discount row only when a discount applies", () => {
    expect(generateDocumentHtml(doc())).not.toContain(">Discount");
    const html = generateDocumentHtml(doc({ discountPercent: 10 }));
    expect(html).toContain("Discount (10%)");
  });

  it("renders the status as a pill", () => {
    const html = generateDocumentHtml(doc({ status: "paid" }));
    expect(html).toContain('class="pill"');
    expect(html).toContain(">Paid<");
  });

  it("prints bank details with the invoice id as reference, only on invoices", () => {
    const biz = profile({ bankName: "First Bank", bankAccountNumber: "123456" });
    const invoice = generateDocumentHtml(doc({ business: biz }));
    expect(invoice).toContain("Payment Details");
    expect(invoice).toContain("First Bank");
    expect(invoice).toContain("Reference: INV-001");
    const quote = generateDocumentHtml(doc({ type: "quote", business: biz }));
    expect(quote).not.toContain("Payment Details");
  });

  it("prints the PO number when given", () => {
    expect(generateDocumentHtml(doc({ poNumber: "PO-99" }))).toContain("PO-99");
    expect(generateDocumentHtml(doc())).not.toContain("PO Number");
  });

  it("uses the configured paper size and adds page-number margin boxes", () => {
    expect(generateDocumentHtml(doc())).toContain("size: A4");
    const letter = generateDocumentHtml(doc({ business: profile({ paperSize: "Letter" }) }));
    expect(letter).toContain("size: Letter");
    expect(letter).toContain("counter(page)");
    expect(letter).toContain("counter(pages)");
  });

  it("keeps the table header repeating across pages", () => {
    expect(generateDocumentHtml(doc())).toContain("thead { display: table-header-group; }");
  });

  it("shows an empty-state row when there are no items", () => {
    expect(generateDocumentHtml(doc({ items: [] }))).toContain("No line items");
  });
});
