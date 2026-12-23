import { afterEach, describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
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
  act(() => {
    useAuthStore.setState({ sessionExpired: false });
  });
});

describe("SessionExpiredBanner", () => {
  it("draws nothing while the session is valid", () => {
    renderBanner();

    expect(screen.queryByText("Session Expired")).toBeNull();
  });

  it("sits in the page flow instead of floating over it", () => {
    useAuthStore.setState({ sessionExpired: true });
    const { container } = renderBanner();

    const notice = screen.getByText("Session Expired").closest("[data-tone]");
    expect(notice).not.toBeNull();

    // It used to be a fixed, viewport-centred pill that covered the page it was
    // warning about. Nothing in the notice may position itself against the
    // viewport.
    expect(notice?.className ?? "").not.toContain("fixed");
    expect(container.querySelector(".fixed")).toBeNull();
    expect(container.querySelector(".inset-0")).toBeNull();
  });

  it("says only 'Session Expired'", () => {
    useAuthStore.setState({ sessionExpired: true });
    renderBanner();

    const notice = screen.getByText("Session Expired").closest("[data-tone]");
    // No explanation and no second call to action: the card is a sign-in form,
    // so the form is the way back in. The dismiss control is an icon whose name
    // is not on the glass, so the visible text is exactly these two words.
    expect(notice?.textContent).toBe("Session Expired");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sign in/i })).not.toBeInTheDocument();
  });

  it("announces itself politely", () => {
    useAuthStore.setState({ sessionExpired: true });
    renderBanner();

    const notice = screen.getByText("Session Expired").closest("[data-tone]");
    expect(notice).toHaveAttribute("role", "status");
    expect(notice).toHaveAttribute("aria-live", "polite");
  });

  it("can be dismissed, which clears the store flag", () => {
    useAuthStore.setState({ sessionExpired: true });
    renderBanner();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(useAuthStore.getState().sessionExpired).toBe(false);
    expect(screen.queryByText("Session Expired")).toBeNull();
  });
});
