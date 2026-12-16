import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import ErrorState, { type AppErrorKind } from "./ErrorState.tsx";
import { clearSiteData } from "@/lib/clearSiteData";

vi.mock("@/lib/clearSiteData", () => ({
  clearSiteData: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/components/appErrorUtils.ts", () => ({
  isDynamicImportError: (error: Error) =>
    error.message.toLowerCase().includes("dynamically imported module"),
}));

interface KindCase {
  kind: AppErrorKind;
  /** The muted status line above the heading: status code plus description. */
  status: string;
  /** The plain-language heading, never a status number. */
  heading: string;
  documentTitle: string;
  /** Footer actions in render order; the first one is the primary action. */
  actions: string[];
}

const kinds: KindCase[] = [
  {
    kind: "not-found",
    status: "404 Not found",
    heading: "We cannot find that page",
    documentTitle: "Page not found – SiteSurveyor",
    actions: ["Go home", "Go back"],
  },
  {
    kind: "forbidden",
    status: "403 Forbidden",
    heading: "You do not have access to this page",
    documentTitle: "Access denied – SiteSurveyor",
    actions: ["Go to your workspace", "Switch account"],
  },
  {
    kind: "unauthorized",
    status: "401 Sign in required",
    heading: "Please sign in to continue",
    documentTitle: "Sign in required – SiteSurveyor",
    actions: ["Sign in again", "Go home"],
  },
  {
    kind: "server-error",
    status: "500 Server error",
    heading: "Something went wrong on our side",
    documentTitle: "Server error – SiteSurveyor",
    actions: ["Try again", "Go home"],
  },
  {
    kind: "maintenance",
    status: "503 Unavailable",
    heading: "We will be back shortly",
    documentTitle: "Temporarily unavailable – SiteSurveyor",
    actions: ["Try again"],
  },
  {
    kind: "offline",
    status: "Offline",
    heading: "You are offline",
    documentTitle: "You are offline – SiteSurveyor",
    actions: ["Try again", "Go home"],
  },
  {
    kind: "chunk",
    status: "Update required",
    heading: "This page needs a fresh copy",
    documentTitle: "Update required – SiteSurveyor",
    actions: ["Refresh app"],
  },
  {
    kind: "runtime",
    status: "Runtime error",
    heading: "Something went wrong on this page",
    documentTitle: "Something went wrong – SiteSurveyor",
    actions: ["Try again", "Go home"],
  },
];

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  document.title = "SiteSurveyor";
});

describe("ErrorState", () => {
  it.each(kinds)(
    "renders $kind as a titled, focused, plain-language page",
    ({ kind, status, heading, documentTitle }) => {
      render(<ErrorState kind={kind} />);

      const title = screen.getByRole("heading", { level: 1, name: heading });
      expect(title).toBeInTheDocument();
      expect(title).toHaveAttribute("tabindex", "-1");
      expect(document.title).toBe(documentTitle);
      expect(document.activeElement).toBe(title);

      const statusLine = screen.getByText(status);
      expect(statusLine.tagName).toBe("P");
      // The code is the heading's description, never its name.
      expect(title).toHaveAccessibleDescription(status);
    },
  );

  it.each(kinds)("uses the status label only outside the headings ($kind)", ({ kind, status }) => {
    const { container } = render(<ErrorState kind={kind} />);

    const headings = Array.from(
      container.querySelectorAll("h1, h2, h3, h4, h5, h6"),
    );
    expect(headings.length).toBeGreaterThan(0);

    for (const heading of headings) {
      const text = heading.textContent?.trim() ?? "";
      expect(text).not.toBe("");
      // No status code reaches a heading: the code lives in the muted label.
      expect(text).not.toMatch(/\d{3}/);
    }

    expect(headings.some((heading) => heading.textContent?.includes(status))).toBe(
      false,
    );
    // No oversized numeral anywhere in the card.
    expect(container.querySelector('[class*="7rem"]')).toBeNull();
    expect(container.querySelector('[class*="8rem"]')).toBeNull();
  });

  it.each(kinds)("gives $kind its own primary action first", ({ kind, actions }) => {
    render(<ErrorState kind={kind} />);

    const buttons = screen.getAllByRole("button");
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(actions);
    expect(buttons[0]).toHaveAccessibleName(actions[0]);
    expect(buttons[0]).toHaveClass("bg-primary");
    for (const secondary of buttons.slice(1)) {
      expect(secondary).not.toHaveClass("bg-primary");
    }
  });

  it.each(kinds)("offers two or three recovery steps for $kind", ({ kind }) => {
    render(<ErrorState kind={kind} />);

    const items = screen.getByRole("list").querySelectorAll("li");
    expect(items.length).toBeGreaterThanOrEqual(2);
    expect(items.length).toBeLessThanOrEqual(3);
    expect(screen.getAllByText(/Still stuck\?/).length).toBeGreaterThan(0);
  });

  it("styles the status label as small muted mono text", () => {
    render(<ErrorState kind="server-error" />);

    expect(screen.getByText("500 Server error")).toHaveClass(
      "font-mono",
      "text-xs",
      "uppercase",
      "text-muted-foreground",
    );
  });

  it("moves focus to the heading again whenever the kind changes", () => {
    const { rerender } = render(<ErrorState kind="runtime" />);
    const first = screen.getByRole("heading", { level: 1 });
    expect(document.activeElement).toBe(first);

    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    expect(document.activeElement).toBe(retry);

    rerender(<ErrorState kind="not-found" />);

    const next = screen.getByRole("heading", {
      level: 1,
      name: "We cannot find that page",
    });
    expect(document.activeElement).toBe(next);
    expect(document.title).toBe("Page not found – SiteSurveyor");
  });

  it("routes the retry action through onRetry", () => {
    const onRetry = vi.fn();
    render(<ErrorState kind="runtime" onRetry={onRetry} />);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("routes the 404 primary action through onHome", () => {
    const onHome = vi.fn();
    render(<ErrorState kind="not-found" onHome={onHome} />);

    fireEvent.click(screen.getByRole("button", { name: "Go home" }));

    expect(onHome).toHaveBeenCalledOnce();
    // "Go back" stays a separate, non-navigating affordance in the footer.
    expect(screen.getByRole("button", { name: "Go back" })).toBeInTheDocument();
  });

  it("clears site data for the update-required state", () => {
    render(<ErrorState kind="chunk" />);

    fireEvent.click(screen.getByRole("button", { name: "Refresh app" }));

    expect(vi.mocked(clearSiteData)).toHaveBeenCalledOnce();
  });

  it("promotes dynamic import failures to the update-required state", () => {
    render(
      <ErrorState
        kind="runtime"
        error={new Error("Failed to fetch dynamically imported module")}
      />,
    );

    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "This page needs a fresh copy",
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh app" })).toBeInTheDocument();
    expect(document.title).toBe("Update required – SiteSurveyor");
  });

  it("keeps technical details behind a dev-only disclosure", () => {
    render(<ErrorState kind="server-error" error={new Error("boom from the server")} />);

    expect(screen.getByText("Technical details")).toBeInTheDocument();
    expect(screen.getByText("boom from the server")).toBeInTheDocument();
  });

  it("hides decorative icons and never marks the heading as an alert", () => {
    const { container } = render(<ErrorState kind="forbidden" />);

    const icons = Array.from(container.querySelectorAll("svg"));
    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) {
      expect(icon).toHaveAttribute("aria-hidden", "true");
    }

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).not.toHaveAttribute("role");
  });
});
