/**
 * The abstract the site publishes must be the one printed on the paper.
 *
 * This suite exists because the two drifted once. The `/paper` page and its
 * citation tags were built from the top-level `abstract` in `CITATION.cff`,
 * which describes the software, while the PDF a reader downloads opens with a
 * different abstract altogether. A reader was shown one text and handed a
 * document that opened with another, and a citation index recorded the wrong
 * one. Nothing in the type system catches that, because both are strings.
 *
 * So the agreement is tested against the sources rather than asserted: the
 * manuscript's front page, the deposit record and this module must all carry
 * the same text. Editing the abstract now means editing all three, and this
 * suite says so loudly instead of letting the page drift silently.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { PAPER } from "./citation.ts";

/**
 * The repository root. Vitest runs from `apps/web`, so the paper and the
 * deposit record are two levels up. `import.meta.url` cannot be used here:
 * under jsdom it is an http URL rather than a file URL, and `readFileSync`
 * refuses it.
 */
const REPO_ROOT = path.resolve(process.cwd(), "..", "..");

function readRepoFile(relative: string): string {
  const file = path.join(REPO_ROOT, relative);

  expect(readFileSync(file, "utf8").length).toBeGreaterThan(0);
  return readFileSync(file, "utf8");
}

/** Collapse the whitespace a folded block or a wrapped source line introduces. */
function flatten(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Strip the inline LaTeX the manuscript uses inside a paragraph. */
function latexToText(text: string): string {
  return flatten(
    text
      .replace(/\\textbf\{([^}]*)\}/g, "$1")
      .replace(/\\texttt\{([^}]*)\}/g, "$1")
      .replace(/\\emph\{([^}]*)\}/g, "$1")
      .replace(/\\enspace/g, " ")
      .replace(/\\,/g, " ")
      .replace(/~/g, " ")
      .replace(/\\&/g, "&")
      .replace(/\\%/g, "%")
      .replace(/\\[a-zA-Z]+/g, ""),
  );
}

/** The abstract block on the manuscript's front page, as plain text. */
function manuscriptAbstract(): string {
  const lines = readRepoFile("paper/main.tex").split("\n");
  const start = lines.findIndex((line) => line.includes("textbf{Abstract.}"));
  const end = lines.findIndex((line) => line.includes("textbf{Keywords.}"));

  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);

  const body = lines
    .slice(start + 1, end)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 && !line.startsWith("\\par") && !line.startsWith("\\vskip"),
    )
    .join(" ");

  return latexToText(body);
}

/** The abstract recorded against the paper in the deposit metadata. */
function depositedAbstract(): string {
  const source = readRepoFile("CITATION.cff");
  const lines = source.split("\n");

  const block = lines.findIndex((line) => line.trim() === "preferred-citation:");
  expect(block).toBeGreaterThanOrEqual(0);

  const key = lines.findIndex(
    (line, index) => index > block && line.trim().startsWith("abstract:"),
  );
  expect(key).toBeGreaterThan(block);

  const folded = [lines[key].trim().replace(/^abstract:\s*>-?\s*$/, "")];
  for (let index = key + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim().length === 0) continue;
    if (!/^\s{4,}\S/.test(line)) break;
    folded.push(line.trim());
  }

  return flatten(folded.join(" "));
}

/** The top-level abstract, which describes the software rather than the paper. */
function softwareAbstract(): string {
  const source = readRepoFile("CITATION.cff");
  const lines = source.split("\n");
  const key = lines.findIndex((line) => line.trim().startsWith("abstract:"));

  expect(key).toBeGreaterThanOrEqual(0);

  const folded = [lines[key].trim().replace(/^abstract:\s*>-?\s*$/, "")];
  for (let index = key + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim().length === 0) continue;
    if (!/^\s{2,}\S/.test(line)) break;
    folded.push(line.trim());
  }

  return flatten(folded.join(" "));
}

describe("the paper's abstract", () => {
  it("is the abstract printed on the manuscript's front page", () => {
    expect(PAPER.abstract).toBe(manuscriptAbstract());
  });

  it("is the abstract recorded against the paper in CITATION.cff", () => {
    expect(PAPER.abstract).toBe(depositedAbstract());
  });

  it("is not the software abstract, which describes the codebase instead", () => {
    const software = softwareAbstract();

    expect(software.length).toBeGreaterThan(0);
    expect(PAPER.abstract).not.toBe(software);
  });
});
