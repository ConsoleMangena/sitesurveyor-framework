import { afterEach, describe, expect, it } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import AuthStoreNotice from "./AuthStoreNotice";
import { useAuthStore } from "../../lib/auth/auth-store";

afterEach(() => {
  useAuthStore.setState({ error: null });
});

describe("AuthStoreNotice", () => {
  it("draws nothing when the workspace opened cleanly", () => {
    render(<AuthStoreNotice />);

    expect(
      screen.queryByText("We could not open your workspace"),
    ).toBeNull();
  });

  it("shows the reason the workspace could not be loaded", () => {
    useAuthStore.setState({
      error: "Your workspace is still being set up. Try again in a moment.",
    });

    render(<AuthStoreNotice />);

    const notice = screen.getByText("We could not open your workspace");
    expect(notice).toBeInTheDocument();
    expect(
      screen.getByText(/Your workspace is still being set up/),
    ).toBeInTheDocument();
    // A failure the reader just hit, not a background condition: it is
    // announced rather than politely queued.
    expect(notice.closest("[data-tone]")).toHaveAttribute("role", "alert");
  });

  it("can be dismissed, which clears the store so it does not follow the reader", () => {
    useAuthStore.setState({ error: "Session lookup failed." });

    render(<AuthStoreNotice />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(useAuthStore.getState().error).toBeNull();
    expect(screen.queryByText("We could not open your workspace")).toBeNull();
  });
});
