import { describe, expect, it } from "vitest";

import {
  formatCertificateDate,
  generateCertificateHtml,
  randomCertificateName,
  type AcademyCertificateData,
} from "./certificate.ts";

const cert: AcademyCertificateData = {
  holderName: 'Ada "The Analyst" <Muse>',
  certificateNo: "SSA-4K7Q2-M9XWD",
  issuedAt: "2026-11-28T10:30:00.000Z",
  lessonsCompleted: 6,
  totalLessons: 6,
  finalScore: 100,
};

describe("generateCertificateHtml", () => {
  it("prints a landscape A4 sheet with the holder, number, date and score", () => {
    const html = generateCertificateHtml(cert);
    expect(html).toContain("A4 landscape");
    expect(html).toContain("SSA-4K7Q2-M9XWD");
    expect(html).toContain("6 of 6");
    expect(html).toContain("100%");
    expect(html).toContain(formatCertificateDate(cert.issuedAt));
  });

  it("escapes the holder name so markup cannot be injected", () => {
    const html = generateCertificateHtml(cert);
    expect(html).not.toContain("<Muse>");
    expect(html).toContain("Ada &quot;The Analyst&quot; &lt;Muse&gt;");
  });

  it("falls back to a generic title when the name is blank", () => {
    const html = generateCertificateHtml({ ...cert, holderName: "   " });
    expect(html).toContain("SiteSurveyor graduate");
  });

  it("reads as a professional certificate: no 'Academy' wording and the name dominates the title", () => {
    const html = generateCertificateHtml(cert);
    // The program is named SiteSurveyor Certification on the document itself.
    expect(html).not.toMatch(/>Academy</);
    expect(html).toContain("SiteSurveyor Certification");
    expect(html).toContain("Certificate of Completion");
    // Hierarchy: the holder name (18mm) is the largest text, well above the
    // title (9.5mm) — extract both sizes and compare.
    const nameSize = Number(/\.holder \{[^}]*font-size: ([\d.]+)mm/.exec(html)?.[1]);
    const titleSize = Number(/\.title \{[^}]*font-size: ([\d.]+)mm/.exec(html)?.[1]);
    expect(nameSize).toBeGreaterThan(titleSize * 1.5);
    // Verification reference on the document.
    expect(html).toContain("sitesurveyor.africa/academy");
  });

  it("carries the SiteSurveyor logo, the brand color schema and a signature", () => {
    const html = generateCertificateHtml(cert);
    // Official logo from the app's public folder.
    expect(html).toContain('src="/logo.svg"');
    // Brand red (#d92d20) frame, seal and accents — the app's --primary schema.
    expect(html).toContain("#d92d20");
    expect(html).toMatch(/border: 2\.2mm double #d92d20/);
    // Slate-900 ink for text.
    expect(html).toContain("#0f172a");
    // Signature block naming the signatory.
    expect(html).toContain("Consolation Mangena");
    expect(html).toContain("Chief Technical Officer — Eineva Labs");
    expect(html).toMatch(/<svg[^>]*viewBox="0 0 240 64"/);
  });
});

describe("formatCertificateDate", () => {
  it("formats ISO dates in long form and passes through invalid input", () => {
    expect(formatCertificateDate("2026-11-28T10:30:00.000Z")).toMatch(/2026/);
    expect(formatCertificateDate("not-a-date")).toBe("not-a-date");
  });
});

describe("randomCertificateName", () => {
  it("picks a first + last name and is deterministic with a seeded rng", () => {
    const name = randomCertificateName(() => 0);
    expect(name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
    expect(randomCertificateName(() => 0)).toBe(name);
    // A different rng position picks a different combination.
    expect(randomCertificateName(() => 0.999)).not.toBe(name);
  });
});
