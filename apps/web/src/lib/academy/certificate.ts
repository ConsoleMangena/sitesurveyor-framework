/**
 * SiteSurveyor certificate of completion document.
 *
 * The certificate is a print product: a landscape A4 sheet in the app's color
 * schema (brand red #d92d20 accents on white, slate-900 text), carrying the
 * official SiteSurveyor logo, a seal and an authorized signature. It is
 * rendered as a standalone HTML document and printed through a hidden iframe
 * (the same mechanism as quote/invoice printing), so "Save as PDF" in the
 * print dialog produces the certificate file.
 *
 * Layout follows current certificate-design practice: the issuer's brand
 * anchors the top, the recipient's name is the single largest element, the
 * title sits second, and exactly what was earned — plus a verification
 * reference — is stated in the body. Two typefaces only: a serif for the
 * display lines (title, name) and a sans for everything else; the script
 * voice is reserved for the signature alone.
 */

export interface AcademyCertificateData {
  holderName: string;
  certificateNo: string;
  /** ISO timestamp of issue. */
  issuedAt: string;
  lessonsCompleted: number;
  totalLessons: number;
  finalScore: number;
}

/** App color schema (see src/index.css tokens), as hex for the print document. */
const INK = "#0f172a"; // --foreground (slate-900)
const MUTED = "#64748b"; // --muted-foreground
const FAINT = "#94a3b8";
const BRAND = "#d92d20"; // brand red — theme-color / logo red
const HAIRLINE = "#e2e8f0"; // --border

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

const HOLDER_FIRST_NAMES = [
  "Amara", "Tendai", "Chipo", "Ropafadzo", "Kudzai", "Nomusa", "Simba", "Tariro",
  "Blessing", "Farai", "Rumbidzai", "Tinashe", "Anesu", "Munashe", "Panashe", "Vimbai",
];

const HOLDER_LAST_NAMES = [
  "Moyo", "Ncube", "Sibanda", "Dube", "Ndlovu", "Moyo", "Tshuma", "Mpofu",
  "Bhebhe", "Gumbo", "Hove", "Katsande", "Lifa", "Siziba", "Zhou", "Maphosa",
];

/**
 * A random holder name for the certificate preview and print — the account
 * name is never placed on the document, and there is no name form: the sheet
 * simply carries a generated name. Deterministic when `rng` is supplied, so
 * tests can pin the pick.
 */
export function randomCertificateName(rng: () => number = Math.random): string {
  const first = HOLDER_FIRST_NAMES[Math.floor(rng() * HOLDER_FIRST_NAMES.length) % HOLDER_FIRST_NAMES.length];
  const last = HOLDER_LAST_NAMES[Math.floor(rng() * HOLDER_LAST_NAMES.length) % HOLDER_LAST_NAMES.length];
  return `${first} ${last}`;
}

export function formatCertificateDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/**
 * The official logo, served from the app's public folder. The print iframe
 * inherits the app's base URL, so "/logo.svg" resolves on the deployed site;
 * printCertificate waits for the image before printing so it lands in the PDF.
 */
const LOGO_IMG = `<img src="/logo.svg" alt="SiteSurveyor logo" style="height:21mm;width:auto;display:block;" />`;

/** Inline SVG seal — an iframe document cannot load the app's icon sprite. */
const SEAL_SVG = `<svg viewBox="0 0 100 100" width="92" height="92" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <circle cx="50" cy="50" r="46" fill="none" stroke="${BRAND}" stroke-width="2.5"/>
  <circle cx="50" cy="50" r="38" fill="none" stroke="${BRAND}" stroke-width="1" stroke-dasharray="3 3"/>
  <path d="M50 30 l5.2 10.6 11.7 1.7 -8.5 8.2 2 11.6 -10.4 -5.5 -10.4 5.5 2 -11.6 -8.5 -8.2 11.7 -1.7 z" fill="${BRAND}"/>
  <text x="50" y="72" text-anchor="middle" font-family="Arial, sans-serif" font-size="11" font-weight="700" fill="${BRAND}" letter-spacing="1.5">SS</text>
</svg>`;

/** Handwritten-style authorized signature, drawn as an inline SVG path (ink). */
const SIGNATURE_SVG = `<svg viewBox="0 0 240 64" width="58mm" height="15.5mm" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <path d="M10 46 C 16 18, 30 8, 30 26 C 30 42, 18 52, 30 50 C 44 47, 50 26, 58 24 C 64 23, 60 42, 68 42 C 76 42, 80 22, 88 24 C 94 26, 90 44, 100 42 C 112 39, 118 20, 128 22 C 136 24, 130 44, 142 42 C 156 39, 164 24, 176 26 C 184 28, 178 42, 190 40 C 202 38, 210 30, 228 34"
    fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/>
  <path d="M8 54 C 70 60, 160 58, 232 46" fill="none" stroke="${INK}" stroke-width="1.6" stroke-linecap="round" opacity="0.85"/>
</svg>`;

export function generateCertificateHtml(cert: AcademyCertificateData): string {
  const holder = escapeHtml(cert.holderName.trim() || "SiteSurveyor graduate");
  const no = escapeHtml(cert.certificateNo);
  const date = escapeHtml(formatCertificateDate(cert.issuedAt));
  const lessons = `${cert.lessonsCompleted} of ${cert.totalLessons}`;
  const score = `${Math.round(cert.finalScore)}%`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>SiteSurveyor Certificate of Completion — № ${no}</title>
<style>
  @page { size: A4 landscape; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    width: 297mm; height: 210mm;
    background: #ffffff; color: ${INK};
    font-family: Arial, Helvetica, sans-serif;
    display: flex; align-items: center; justify-content: center;
  }
  .sheet {
    width: 277mm; height: 190mm;
    border: 2.2mm double ${BRAND};
    outline: 0.4mm solid ${HAIRLINE}; outline-offset: -4.2mm;
    padding: 10mm 18mm 9mm;
    display: flex; flex-direction: column; align-items: center; text-align: center;
  }
  /* Issuer brand first, anchoring the top without dominating the page. */
  .logo { height: 15mm; display: flex; align-items: center; margin-bottom: 5.5mm; }
  .issuer { font-size: 4.2mm; letter-spacing: 3.2mm; text-transform: uppercase; color: ${BRAND}; font-weight: 700; }
  /* Title second in the hierarchy — present, not competing with the name. */
  .title { margin: 7mm 0 0; font-family: Georgia, 'Times New Roman', serif; font-size: 9.5mm; font-weight: 400; letter-spacing: 1.6mm; text-transform: uppercase; color: ${INK}; }
  .rule { width: 52mm; border-top: 0.45mm solid ${BRAND}; margin: 3mm 0 3.4mm; }
  .certifies { font-family: Georgia, serif; font-style: italic; font-size: 4.8mm; color: ${MUTED}; }
  /* The recipient's name is the largest element on the sheet — a restrained
     serif italic, not an ornate script, so it stays readable in print. */
  .holder { margin-top: 1.6mm; font-family: Georgia, 'Times New Roman', serif; font-style: italic; font-size: 18mm; line-height: 1.15; color: ${INK}; }
  .statement { margin-top: 3.4mm; font-size: 4.4mm; line-height: 1.65; color: ${MUTED}; max-width: 200mm; }
  .meta { margin-top: 6mm; display: flex; gap: 11mm; font-size: 3.7mm; color: ${MUTED}; text-transform: uppercase; letter-spacing: 0.8mm; }
  .meta b { display: block; color: ${INK}; font-size: 4.4mm; margin-top: 1mm; letter-spacing: 0.2mm; text-transform: none; }
  .footer { margin-top: auto; display: flex; align-items: flex-end; justify-content: space-between; width: 100%; padding: 0 4mm; }
  .sig { text-align: center; font-size: 4mm; }
  .sig .line { width: 62mm; border-top: 0.3mm solid ${FAINT}; margin-top: 1mm; padding-top: 1.5mm; font-weight: 700; color: ${INK}; }
  .sig .role { font-size: 3.3mm; color: ${MUTED}; margin-top: 0.8mm; }
  .no { font-family: 'Courier New', monospace; font-size: 4.4mm; color: ${INK}; letter-spacing: 0.5mm; }
  .verify { text-align: right; font-size: 3.5mm; color: ${MUTED}; line-height: 1.55; }
</style>
</head>
<body>
  <div class="sheet">
    <div class="logo">${LOGO_IMG}</div>
    <div class="issuer">Eineva Labs · SiteSurveyor Certification</div>
    <div class="title">Certificate of Completion</div>
    <div class="rule"></div>
    <div class="certifies">This is to certify that</div>
    <div class="holder">${holder}</div>
    <p class="statement">
      has successfully completed the SiteSurveyor professional training program —
      ${lessons} lessons covering projects, Earth Observation surveys, the marketplace,
      transport, assets and billing — passing every lesson quiz with a final score of ${score}.
    </p>
    <div class="meta">
      <span>Certificate №<b class="no">${no}</b></span>
      <span>Issued<b>${date}</b></span>
      <span>Lessons<b>${lessons}</b></span>
      <span>Final score<b>${score}</b></span>
    </div>
    <div class="footer">
      <div class="sig">
        ${SIGNATURE_SVG}
        <div class="line">Consolation Mangena</div>
        <div class="role">Chief Technical Officer — Eineva Labs</div>
      </div>
      ${SEAL_SVG}
      <div class="verify">
        Verify this certificate at<br /><b class="no">sitesurveyor.africa/academy</b><br />Certificate № ${no}
      </div>
    </div>
  </div>
</body>
</html>`;
}

/** Prints the certificate (or "Save as PDF") via a hidden iframe. */
export function printCertificate(cert: AcademyCertificateData): void {
  const iframe = document.createElement("iframe");
  iframe.title = `SiteSurveyor certificate of completion ${cert.certificateNo}`;
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.cssText =
    "position:fixed;left:-9999px;top:-9999px;width:297mm;height:210mm;border:0;overflow:hidden;";
  document.body.appendChild(iframe);

  const printWindow = iframe.contentWindow;
  const printDoc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!printWindow || !printDoc) {
    iframe.remove();
    return;
  }

  printDoc.open();
  printDoc.write(generateCertificateHtml(cert));
  printDoc.close();

  const triggerPrint = () => {
    printWindow.focus();
    printWindow.print();
    window.setTimeout(() => iframe.remove(), 1000);
  };

  // Wait for the document AND its images (the logo) so the PDF is complete.
  const whenReady = () =>
    new Promise<void>((resolve) => {
      const images = Array.from(printDoc.images);
      const pending = images.filter((img) => !img.complete);
      if (pending.length === 0) {
        resolve();
        return;
      }
      let left = pending.length;
      for (const img of pending) {
        img.addEventListener("load", () => { left -= 1; if (left === 0) resolve(); });
        img.addEventListener("error", () => { left -= 1; if (left === 0) resolve(); });
      }
    });

  const start = () => {
    void whenReady().then(() => window.setTimeout(triggerPrint, 50));
  };

  if (printDoc.readyState === "complete") {
    start();
  } else {
    printWindow.addEventListener("load", start);
  }
}
