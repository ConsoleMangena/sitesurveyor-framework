import { afterEach, describe, expect, it } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import SessionExpiredBanner from "./SessionExpiredBanner";
import { useAuthStore } from "../lib/auth/auth-store";

function renderBanner() {
  return render(
    <MemoryRouter>
      <SessionExpiredBanner />
    </MemoryRouter>,
  );
}

afterEach(() => {
  useAuthStore.setState({ sessionExpired: false });
});

describe("SessionExpiredBanner", () => {
  it("draws nothing while the session is valid", () => {
    renderBanner();

    expect(screen.queryByText("Session expired")).toBeNull();
  });

  it("sits in the page flow instead of floating over it", () => {
    useAuthStore.setState({ sessionExpired: true });
    const { container } = renderBanner();

    const notice = screen.getByText("Session expired").closest("[data-tone]");
    expect(notice).not.toBeNull();

    // The old version was a fixed, viewport-centred pill: it covered the page
    // it was warning about. Nothing in the notice may position itself against
    // the viewport.
    expect(notice?.className ?? "").not.toContain("fixed");
    expect(container.querySelector(".fixed")).toBeNull();
    expect(container.querySelector(".inset-0")).toBeNull();
  });

  it("announces itself politely and offers the way back in", () => {
    useAuthStore.setState({ sessionExpired: true });
    renderBanner();

    const notice = screen.getByText("Session expired").closest("[data-tone]");
    expect(notice).toHaveAttribute("role", "status");
    expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      "/login",
    );
  });

  it("can be dismissed, which clears the store flag", () => {
    useAuthStore.setState({ sessionExpired: true });
    renderBanner();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(useAuthStore.getState().sessionExpired).toBe(false);
    expect(screen.queryByText("Session expired")).toBeNull();
  });
});
