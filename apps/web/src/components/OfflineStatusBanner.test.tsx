import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import OfflineStatusBanner from "./OfflineStatusBanner";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("OfflineStatusBanner", () => {
  it("explains the connectivity limits without promising local changes", () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    render(<OfflineStatusBanner />);

    expect(screen.getByRole("status")).toHaveTextContent(
      "Cached app pages may remain available. Workspace reads and writes, sign-in, and other network operations require a connection.",
    );
    expect(screen.queryByText(/local changes/i)).not.toBeInTheDocument();
  });

  it("reacts to offline and online events", () => {
    const online = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(true);
    render(<OfflineStatusBanner />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    online.mockReturnValue(false);
    act(() => window.dispatchEvent(new Event("offline")));
    expect(screen.getByRole("status")).toBeInTheDocument();

    online.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event("online")));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
