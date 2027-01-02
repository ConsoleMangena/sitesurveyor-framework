import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { PAPER } from "../../lib/paper/citation.ts";
import { getPublicWebOrigin } from "../../lib/platform.ts";
import PaperPage from "./PaperPage";

/**
 * The paper page is anonymous: it renders from the route it is served at, with
 * only a router around it.
 */
function renderPaper() {
  return render(
    <MemoryRouter initialEntries={["/paper"]}>
      <PaperPage />
    </MemoryRouter>,
  );
}

function contentOf(name: string): string | null {
  return (
    document.head
      .querySelector(`meta[name="${name}"]`)
      ?.getAttribute("content") ?? null
  );
}

describe("paper page", () => {
  it("links no paper the site does not serve", () => {
    renderPaper();

    // Every PDF address on the page has to be one the build emits. The working
    // drafts that used to be listed here were never built, so each answered
    // with the app shell instead of a document; the deposited paper is the only
    // PDF this page offers, and it is the file Zenodo holds.
    const hrefs = Array.from(document.querySelectorAll("a[href$='.pdf']"), (a) =>
      a.getAttribute("href"),
    );
    expect(hrefs).toEqual(["/paper/framework.pdf"]);
  });

  it("prints the deposited abstract as body text", () => {
    renderPaper();

    expect(screen.getByRole("heading", { name: "Abstract" })).toBeInTheDocument();

    // The abstract is one folded block in the citation record, so the page
    // splits it at sentence ends. Every sentence has to be in the document
    // itself — this is the text a search engine and Google Scholar index, and
    // a record whose abstract never reaches the HTML is a record nobody finds.
    const article = screen.getByRole("article");
    for (const sentence of PAPER.abstract.split(". ")) {
      expect(article).toHaveTextContent(sentence);
    }
  });

  it("names the author with her affiliation and ORCID", () => {
    renderPaper();

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      PAPER.title,
    );
    expect(screen.getByText("Consolation Mangena")).toBeInTheDocument();
    expect(screen.getByText(new RegExp(PAPER.author.affiliation))).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /ORCID 0009-0006-2708-914X/ }),
    ).toHaveAttribute("href", PAPER.author.orcid);
  });

  it("offers the paper as a local download and as its Zenodo record", () => {
    renderPaper();

    expect(
      screen.getByRole("link", { name: /Download the PDF/ }),
    ).toHaveAttribute("href", "/paper/framework.pdf");

    // Absolute, because it leaves the site: the DOI resolver has to be named,
    // not a path on this host.
    const zenodo = screen.getByRole("link", { name: /Read it at Zenodo/ });
    expect(zenodo).toHaveAttribute("href", "https://doi.org/10.5281/zenodo.24288094");
    expect(zenodo.getAttribute("href")).toMatch(/^https:\/\//);
  });

  it("gives the citation in the form the repository publishes", () => {
    renderPaper();

    const citation = screen.getByText(/Mangena, C\. \(2026\)/);
    expect(citation).toHaveTextContent(PAPER.doi);
    expect(citation).toHaveTextContent("Available at:");
  });

  it("publishes the citation tags Google Scholar reads", () => {
    renderPaper();

    expect(contentOf("citation_title")).toBe(PAPER.title);
    expect(contentOf("citation_doi")).toContain(PAPER.doi);

    // Scholar throws away a record whose PDF address is a path, because it has
    // no host to fetch the file from.
    const pdfUrl = contentOf("citation_pdf_url") ?? "";
    expect(pdfUrl).toBe(`${getPublicWebOrigin()}${PAPER.pdfPath}`);
    expect(pdfUrl).toMatch(/^https:\/\//);

    // The Dublin Core pair repeats the same paper for the older vocabulary.
    expect(contentOf("dc.title")).toBe(PAPER.title);
    expect(contentOf("dc.creator")).toBeTruthy();
  });

  it("publishes the organisation and the article as structured data", () => {
    renderPaper();

    const blocks = [
      ...document.head.querySelectorAll('script[type="application/ld+json"]'),
    ].map((script) => JSON.parse(script.textContent ?? "{}") as { "@type"?: string });

    expect(blocks).toContainEqual(
      expect.objectContaining({ "@type": "Organization" }),
    );
    expect(blocks).toContainEqual(
      expect.objectContaining({
        "@type": "ScholarlyArticle",
        headline: PAPER.title,
        abstract: PAPER.abstract,
      }),
    );
  });
});
