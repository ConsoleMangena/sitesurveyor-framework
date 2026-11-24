import type { BusinessProfile } from "./businessProfile.ts";

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/** Strips characters that would break a single-quoted CSS content string. */
function cssString(value: string) {
  return value.replace(/['"\\]/g, "").trim();
}

export interface PrintableLineItem {
  description: string;
  qty: number;
  unit: string | null;
  rate: number;
}

export type DocumentTheme = "modern" | "classic" | "minimal";

export interface PrintableDocument {
  type: "quote" | "invoice";
  id: string;
  status: string;
  client: string;
  project: string | null;
  date: string;
  dueDate?: string | null;
  expiryDate?: string | null;
  items: PrintableLineItem[];
  business: BusinessProfile;
  notes?: string;
  terms?: string;
  theme?: DocumentTheme;
  /** Optional client purchase-order number, printed in the meta grid. */
  poNumber?: string | null;
  /** Optional discount applied before VAT, as a percentage and/or fixed amount. */
  discountPercent?: number | null;
  discountFixed?: number | null;
}

export interface DocumentTotals {
  subtotal: number;
  discount: number;
  vatRate: number;
  vat: number;
  total: number;
}

const DEFAULT_VAT_RATE = 15;

function round2(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function normaliseVatRate(value: number | null | undefined) {
  const n = Number(value ?? DEFAULT_VAT_RATE);
  if (!Number.isFinite(n)) return DEFAULT_VAT_RATE;
  return Math.min(100, Math.max(0, n));
}

export function formatDocCurrency(value: number, currency = "USD") {
  const code = /^[A-Za-z]{3}$/.test(currency) ? currency.toUpperCase() : "USD";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: code }).format(value);
  } catch {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
  }
}

export function calculateDocumentTotal(
  items: PrintableLineItem[],
  options?: {
    vatRate?: number | null;
    discountPercent?: number | null;
    discountFixed?: number | null;
  },
): DocumentTotals {
  const subtotal = round2(
    items.reduce((sum, item) => sum + (Number(item.qty) || 0) * (Number(item.rate) || 0), 0),
  );
  const percent = Math.max(0, Number(options?.discountPercent) || 0);
  const fixed = Math.max(0, Number(options?.discountFixed) || 0);
  const discount = round2(Math.min(subtotal, (subtotal * percent) / 100 + fixed));
  const vatRate = normaliseVatRate(options?.vatRate);
  const vat = round2(((subtotal - discount) * vatRate) / 100);
  const total = round2(subtotal - discount + vat);
  return { subtotal, discount, vatRate, vat, total };
}

function formatDate(isoDate: string) {
  return new Date(isoDate).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

const NEWLINE = String.fromCharCode(10);

function formatMultiline(value: string) {
  return escapeHtml(value).split(NEWLINE).join("<br />");
}

const STATUS_STYLES: Record<string, { bg: string; color: string; border: string }> = {
  paid: { bg: "#dcfce7", color: "#166534", border: "#86efac" },
  accepted: { bg: "#dcfce7", color: "#166534", border: "#86efac" },
  sent: { bg: "#dbeafe", color: "#1e40af", border: "#93c5fd" },
  overdue: { bg: "#fee2e2", color: "#991b1b", border: "#fca5a5" },
  declined: { bg: "#fee2e2", color: "#991b1b", border: "#fca5a5" },
  draft: { bg: "#f3f4f6", color: "#374151", border: "#d1d5db" },
};

function statusKey(status: string) {
  return status.trim().toLowerCase().replace(/[^a-z]/g, "");
}

function prettifyStatus(status: string) {
  const key = statusKey(status);
  return key ? key.charAt(0).toUpperCase() + key.slice(1) : status;
}

function statusPill(status: string) {
  const style = STATUS_STYLES[statusKey(status)] ?? STATUS_STYLES.draft;
  return `<span class="pill" style="background:${style.bg};color:${style.color};border:1px solid ${style.border};">${escapeHtml(prettifyStatus(status))}</span>`;
}

interface ThemeStyles {
  accent: string;
  accentLight: string;
  headerBorder: string;
  tableHeadBg: string;
  tableHeadText: string;
  tableBorder: string;
  totalBg: string;
  totalText: string;
  cardBorder: string;
  fontFamily: string;
}

function getThemeStyles(theme: DocumentTheme): ThemeStyles {
  switch (theme) {
    case "classic":
      return {
        accent: "#1f2937",
        accentLight: "#f3f4f6",
        headerBorder: "#1f2937",
        tableHeadBg: "#f3f4f6",
        tableHeadText: "#111827",
        tableBorder: "#d1d5db",
        totalBg: "#1f2937",
        totalText: "#ffffff",
        cardBorder: "#d1d5db",
        fontFamily: 'Georgia, "Times New Roman", Times, serif',
      };
    case "minimal":
      return {
        accent: "#000000",
        accentLight: "#ffffff",
        headerBorder: "#000000",
        tableHeadBg: "#ffffff",
        tableHeadText: "#000000",
        tableBorder: "#000000",
        totalBg: "#ffffff",
        totalText: "#000000",
        cardBorder: "#000000",
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif',
      };
    case "modern":
    default:
      return {
        accent: "#2563eb",
        accentLight: "#eff6ff",
        headerBorder: "#2563eb",
        tableHeadBg: "#eff6ff",
        tableHeadText: "#1d4ed8",
        tableBorder: "#bfdbfe",
        totalBg: "#111827",
        totalText: "#ffffff",
        cardBorder: "#dbe3ef",
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif',
      };
  }
}

export function generateDocumentHtml(doc: PrintableDocument): string {
  const theme = doc.theme ?? "modern";
  const styles = getThemeStyles(theme);
  const business = doc.business;
  const currency = business.currency || "USD";
  const vatRate = normaliseVatRate(business.vatRate);
  const paper = business.paperSize === "Letter" ? "Letter" : "A4";
  const sheetWidth = paper === "Letter" ? "216mm" : "210mm";
  const sheetHeight = paper === "Letter" ? "279.4mm" : "297mm";
  const money = (value: number) => formatDocCurrency(value, currency);
  const { subtotal, discount, vat, total } = calculateDocumentTotal(doc.items, {
    vatRate,
    discountPercent: doc.discountPercent,
    discountFixed: doc.discountFixed,
  });
  const title = doc.type === "quote" ? "QUOTATION" : "INVOICE";
  const totalLabel = doc.type === "quote" ? "Total Amount" : "Amount Due";

  const rows = doc.items
    .filter((item) => item.description.trim().length > 0)
    .map(
      (item) => `
        <tr>
          <td>${escapeHtml(item.description)}</td>
          <td class="num">${Number(item.qty) || 0}</td>
          <td>${escapeHtml(item.unit || "—")}</td>
          <td class="num">${money(Number(item.rate) || 0)}</td>
          <td class="num">${money((Number(item.qty) || 0) * (Number(item.rate) || 0))}</td>
        </tr>`,
    )
    .join("");

  const dateRows = [
    { label: "Issue Date", value: formatDate(doc.date) },
    doc.type === "invoice" && doc.dueDate
      ? { label: "Due Date", value: formatDate(doc.dueDate) }
      : null,
    doc.type === "quote" && doc.expiryDate
      ? { label: "Expires On", value: formatDate(doc.expiryDate) }
      : null,
    doc.poNumber ? { label: "PO Number", value: doc.poNumber } : null,
    { label: "Status", value: "", pill: statusPill(doc.status) },
  ].filter(Boolean) as { label: string; value: string; pill?: string }[];

  const companyMetaLines = [
    business.address,
    business.taxNumber ? `Tax No: ${business.taxNumber}` : "",
    business.phone,
    business.email,
    business.website,
  ]
    .filter(Boolean)
    .join(" <span class=\"sep\">|</span> ");

  const logoHtml = `<img src="${window.location.origin}/logo.png" alt="" />`;

  const notesHtml = doc.notes
    ? `<div class="notes"><strong>Notes</strong>${formatMultiline(doc.notes)}</div>`
    : "";
  const termsHtml = doc.terms
    ? `<div class="terms"><strong>Terms &amp; Conditions</strong>${formatMultiline(doc.terms)}</div>`
    : "";

  const bankLines = [
    business.bankName ? `Bank: ${business.bankName}` : "",
    business.bankAccountName ? `Account name: ${business.bankAccountName}` : "",
    business.bankAccountNumber ? `Account number: ${business.bankAccountNumber}` : "",
    business.bankBranch ? `Branch: ${business.bankBranch}` : "",
  ].filter(Boolean);
  const paymentHtml =
    doc.type === "invoice" && bankLines.length > 0
      ? `<div class="notes payment"><strong>Payment Details</strong>${bankLines
          .map(escapeHtml)
          .join("<br />")}<br />Reference: ${escapeHtml(doc.id)}</div>`
      : "";

  const discountLabel =
    (Number(doc.discountPercent) || 0) > 0 ? ` (${Number(doc.discountPercent)}%)` : "";
  const discountRow =
    discount > 0
      ? `<div class="total-row"><span>Discount${escapeHtml(discountLabel)}</span><strong>${money(-discount)}</strong></div>`
      : "";

  const footerLeft = cssString(business.name ? `${business.name} — ${doc.id}` : doc.id);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)} ${escapeHtml(doc.id)}</title>
  <style>
    * { box-sizing: border-box; }
    @page {
      size: ${paper};
      margin: 16mm 12mm 20mm 12mm;
      @bottom-left {
        content: '${footerLeft}';
        font-family: ${styles.fontFamily};
        font-size: 8pt;
        color: #64748b;
      }
      @bottom-right {
        content: 'Page ' counter(page) ' of ' counter(pages);
        font-family: ${styles.fontFamily};
        font-size: 8pt;
        color: #64748b;
      }
    }
    body {
      margin: 0;
      font-family: ${styles.fontFamily};
      color: #1f2937;
      background: #f1f5f9;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .page {
      width: ${sheetWidth};
      min-height: ${sheetHeight};
      margin: 0 auto;
      padding: 0;
      background: #fff;
      box-shadow: 0 10px 30px rgba(0,0,0,0.06);
      display: flex;
      flex-direction: column;
    }
    .sheet-body { padding: 14mm 12mm; display: flex; flex-direction: column; flex: 1; }
    header.top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      padding-bottom: 16px;
      border-bottom: ${theme === "minimal" ? "2px" : "4px"} solid ${styles.headerBorder};
    }
    .brand { display: flex; align-items: center; gap: 12px; max-width: 60%; }
    .brand img { width: auto; height: ${theme === "minimal" ? "48" : "56"}px; max-width: 140px; object-fit: contain; }
    .brand-block { display: flex; flex-direction: column; }
    .brand-title {
      font-size: ${theme === "classic" ? "24" : "22"}px;
      font-weight: ${theme === "classic" ? "700" : "800"};
      color: #111827;
      letter-spacing: ${theme === "classic" ? "0" : "-0.02em"};
      margin: 0;
    }
    .brand-meta {
      font-size: 10px;
      color: #64748b;
      margin: 5px 0 0;
      line-height: 1.5;
    }
    .brand-meta .sep { margin: 0 6px; color: #cbd5e1; }
    .doc-title { text-align: right; }
    .doc-title h1 {
      margin: 0;
      font-size: ${theme === "classic" ? "26" : "28"}px;
      letter-spacing: ${theme === "minimal" ? "4px" : "2px"};
      color: #111827;
      font-weight: ${theme === "minimal" ? "300" : "800"};
    }
    .doc-title p {
      margin: 6px 0 0;
      color: #64748b;
      font-size: 13px;
    }
    .meta-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 12px;
      margin: 18px 0;
    }
    .meta-card {
      border: 1px solid ${styles.cardBorder};
      border-radius: ${theme === "minimal" ? "0" : "8px"};
      padding: 10px 12px;
      page-break-inside: avoid;
    }
    .meta-label {
      color: #64748b;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      margin-bottom: 6px;
    }
    .meta-value {
      font-size: 14px;
      font-weight: 700;
      color: #172033;
      line-height: 1.35;
      overflow-wrap: break-word;
      word-break: break-word;
    }
    .meta-value-muted {
      font-weight: 400;
      color: #4b5563;
    }
    .pill {
      display: inline-block;
      padding: 2px 10px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
    }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; table-layout: fixed; }
    thead { display: table-header-group; }
    th.desc { width: 46%; }
    th.qty { width: 10%; }
    th.unit { width: 14%; }
    th.rate { width: 14%; }
    th.total { width: 16%; }
    th {
      background: ${styles.tableHeadBg};
      color: ${styles.tableHeadText};
      text-align: left;
      font-size: 10px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      font-weight: 700;
      padding: 11px 10px;
      border-bottom: 1px solid ${styles.tableBorder};
    }
    td {
      padding: 10px;
      border-bottom: 1px solid ${theme === "minimal" ? "#e5e7eb" : "#e5eaf2"};
      font-size: 12px;
      vertical-align: top;
      overflow-wrap: break-word;
      word-break: break-word;
    }
    tr { page-break-inside: avoid; }
    .num { text-align: right; white-space: nowrap; }
    .totals {
      width: 100%;
      max-width: 300px;
      margin-left: auto;
      margin-top: 18px;
      border: 1px solid ${styles.cardBorder};
      border-radius: ${theme === "minimal" ? "0" : "10px"};
      overflow: hidden;
      page-break-inside: avoid;
    }
    .total-row {
      display: flex;
      justify-content: space-between;
      padding: 10px 16px;
      border-bottom: 1px solid ${theme === "minimal" ? "#e5e7eb" : "#e5eaf2"};
      font-size: 12px;
    }
    .total-row:last-child {
      border-bottom: none;
      background: ${styles.totalBg};
      color: ${styles.totalText};
      font-size: 14px;
      font-weight: 800;
    }
    .footer {
      margin-top: auto;
      padding-top: 14px;
      border-top: 1px solid ${theme === "minimal" ? "#000" : "#e5eaf2"};
      color: #64748b;
      font-size: 11px;
      display: flex;
      justify-content: space-between;
      gap: 16px;
    }
    .notes, .terms {
      margin-top: 16px;
      padding: 10px 12px;
      background: ${theme === "minimal" ? "#fff" : "#f8fafc"};
      border: 1px solid ${theme === "minimal" ? "#000" : "#e2e8f0"};
      border-radius: ${theme === "minimal" ? "0" : "8px"};
      font-size: 11px;
      color: #475569;
      line-height: 1.5;
      page-break-inside: avoid;
    }
    .notes strong, .terms strong {
      display: block;
      color: #1e293b;
      margin-bottom: 6px;
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
    @media print {
      body { background: #fff; }
      /* The @page rule supplies margins and the repeating footer/page numbers,
         so the on-screen sheet chrome is dropped when printing. */
      .page { width: auto; min-height: auto; margin: 0; padding: 0; box-shadow: none; }
      .sheet-body { padding: 0; }
      .footer { display: none; }
    }
    @media screen {
      body { padding: 24px 0; }
    }
  </style>
</head>
<body>
  <main class="page">
    <div class="sheet-body">
    <header class="top">
      <div class="brand">
        ${logoHtml}
        ${business.name ? `
        <div class="brand-block">
          <p class="brand-title">${escapeHtml(business.name)}</p>
          ${companyMetaLines ? `<p class="brand-meta">${companyMetaLines}</p>` : ""}
        </div>` : ""}
      </div>
      <div class="doc-title">
        <h1>${title}</h1>
        <p>${escapeHtml(doc.id)}</p>
      </div>
    </header>

    <section class="meta-grid">
      <div class="meta-card">
        <div class="meta-label">Bill To</div>
        <div class="meta-value">${escapeHtml(doc.client || "—")}</div>
      </div>
      <div class="meta-card">
        <div class="meta-label">Project</div>
        <div class="meta-value">${escapeHtml(doc.project || "—")}</div>
      </div>
      ${dateRows
        .map(
          (row) => `
        <div class="meta-card">
          <div class="meta-label">${escapeHtml(row.label)}</div>
          <div class="meta-value meta-value-muted">${row.pill ?? escapeHtml(row.value)}</div>
        </div>`,
        )
        .join("")}
    </section>

    <table>
      <thead>
        <tr>
          <th class="desc">Description</th>
          <th class="qty num">Qty</th>
          <th class="unit">Unit</th>
          <th class="rate num">Rate</th>
          <th class="total num">Total</th>
        </tr>
      </thead>
      <tbody>${rows || `<tr><td colspan="5" style="text-align:center;color:#94a3b8;">No line items</td></tr>`}</tbody>
    </table>

    <section class="totals">
      <div class="total-row"><span>Subtotal</span><strong>${money(subtotal)}</strong></div>
      ${discountRow}
      <div class="total-row"><span>VAT (${vatRate}%)</span><strong>${money(vat)}</strong></div>
      <div class="total-row"><span>${totalLabel}</span><strong>${money(total)}</strong></div>
    </section>

    ${paymentHtml}
    ${notesHtml}
    ${termsHtml}

    <footer class="footer">
      ${business.name ? `<span>${escapeHtml(business.name)}</span>` : ""}
      <span>Generated ${new Date().toLocaleDateString("en-GB")}</span>
    </footer>
    </div>
  </main>
</body>
</html>`;
}

export function printDocument(doc: PrintableDocument): void {
  const iframe = document.createElement("iframe");
  iframe.title = `Print ${doc.type} ${doc.id}`;
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.cssText =
    "position:fixed;left:-9999px;top:-9999px;width:210mm;height:297mm;border:0;overflow:hidden;";
  document.body.appendChild(iframe);

  const printWindow = iframe.contentWindow;
  const printDoc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!printWindow || !printDoc) {
    iframe.remove();
    return;
  }

  printDoc.open();
  printDoc.write(generateDocumentHtml(doc));
  printDoc.close();

  // The hidden iframe must be tall enough for the whole document, otherwise
  // the print dialog silently clips everything past the first page.
  const syncSize = () => {
    const height = Math.max(
      printDoc.documentElement?.scrollHeight ?? 0,
      printDoc.body?.scrollHeight ?? 0,
    );
    if (height > 0) iframe.style.height = `${height}px`;
  };
  syncSize();
  printWindow.addEventListener("load", syncSize);

  const triggerPrint = () => {
    syncSize();
    printWindow.focus();
    printWindow.print();
    window.setTimeout(() => iframe.remove(), 1000);
  };

  const logo = printDoc.querySelector("img");
  const logoReady =
    !logo || logo.complete
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          logo.addEventListener("load", () => resolve(), { once: true });
          logo.addEventListener("error", () => resolve(), { once: true });
        });
  const fonts = printDoc as Document & { fonts?: { ready: Promise<unknown> } };
  const fontsReady = fonts.fonts?.ready ?? Promise.resolve();

  void Promise.race([
    Promise.all([logoReady, fontsReady]),
    new Promise((resolve) => window.setTimeout(resolve, 1500)),
  ]).then(triggerPrint);
}
