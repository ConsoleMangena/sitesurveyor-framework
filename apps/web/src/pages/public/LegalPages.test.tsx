import type { ComponentType } from "react";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { getPublicWebOrigin } from "../../lib/platform.ts";
import PrivacyPage from "./PrivacyPage";
import TermsPage from "./TermsPage";

/**
 * The two documents are reachable without a session, so they render from the
 * route they will be served at, with only a router around them.
 */
function renderPage(Component: ComponentType, path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Component />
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

/**
 * The head both documents publish.
 *
 * They used to keep themselves out of the index while the copy was a draft.
 * That is the wrong call for a product that takes card payments: published
 * terms and a privacy policy are a trust signal, and the "About this site"
 * evaluation looks for them. The route table owns the title, the description
 * and the canonical address now, so what is asserted here is that the page
 * hands a crawler an answer rather than a refusal.
 */
function expectPublishedHead(path: string) {
  expect(contentOf("robots")).toBe("index, follow");
  expect(contentOf("description")).toBeTruthy();
  expect(
    document.head
      .querySelector<HTMLLinkElement>('link[rel="canonical"]')
      ?.getAttribute("href"),
  ).toBe(`${getPublicWebOrigin()}${path}`);
}

function expectDocumentPage(title: string) {
  // One h1 only: the public header draws the brand without a heading, and each
  // section below is an h2, so the outline has a single top-level entry.
  const levelOne = screen.getAllByRole("heading", { level: 1 });
  expect(levelOne).toHaveLength(1);
  expect(levelOne[0]).toHaveTextContent(title);
  expect(screen.getAllByRole("heading", { level: 2 }).length).toBeGreaterThan(0);

  // The notice is calm but present, and says what the document is.
  const notice = screen.getByRole("complementary", { name: "Document status" });
  expect(notice).toHaveTextContent("Draft for review");

  // Unanswered questions are visible in the copy, not silently filled in.
  expect(screen.getAllByText(/\[TO CONFIRM/).length).toBeGreaterThan(0);

  expect(screen.getByText(/Last updated/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Back to sign in" })).toHaveAttribute(
    "href",
    "/login",
  );
}

describe("legal document pages", () => {
  it("renders the terms of service as a readable, indexable draft", () => {
    renderPage(TermsPage, "/terms");
    expectDocumentPage("Terms of Service");
    expectPublishedHead("/terms");
  });

  it("renders the privacy policy as a readable, indexable draft", () => {
    renderPage(PrivacyPage, "/privacy");
    expectDocumentPage("Privacy Policy");
    expectPublishedHead("/privacy");
  });
});
