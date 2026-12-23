import type { ComponentType } from "react";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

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
  it("renders the terms of service as a readable draft", () => {
    renderPage(TermsPage, "/terms");
    expectDocumentPage("Terms of Service");
  });

  it("renders the privacy policy as a readable draft", () => {
    renderPage(PrivacyPage, "/privacy");
    expectDocumentPage("Privacy Policy");
  });
});
