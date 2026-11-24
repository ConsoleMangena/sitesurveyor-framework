import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PublicPage } from "./PublicPage";

vi.mock("./PublicWebOnly.tsx", () => ({
  PublicWebOnly: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("./PublicHeader.tsx", () => ({
  PublicHeader: () => <header><nav>Public navigation</nav></header>,
}));
vi.mock("./PublicFooter.tsx", () => ({
  PublicFooter: () => <footer>Public footer</footer>,
}));

describe("PublicPage", () => {
  it("puts a skip link before repeated navigation and targets focusable main content", () => {
    render(<PublicPage><h1>Public content</h1></PublicPage>);

    const skipLink = screen.getByRole("link", { name: "Skip to main content" });
    const main = screen.getByRole("main");
    const header = screen.getByRole("banner");

    expect(skipLink).toHaveAttribute("href", "#public-main-content");
    expect(main).toHaveAttribute("id", "public-main-content");
    expect(main).toHaveAttribute("tabindex", "-1");
    expect(skipLink.compareDocumentPosition(header)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );

    skipLink.focus();
    expect(skipLink).toHaveFocus();
    main.focus();
    expect(main).toHaveFocus();
  });
});
